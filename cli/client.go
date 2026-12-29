package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type project struct {
	Slug        string       `json:"slug"`
	URL         string       `json:"url"`
	Deployments []deployment `json:"deployments"`
}

type deployment struct {
	ID            string    `json:"id"`
	PRNumber      *int      `json:"pr_number"`
	CommitSHA     string    `json:"commit_sha"`
	CommitMessage string    `json:"commit_message"`
	Status        string    `json:"status"`
	Error         string    `json:"error"`
	CreatedAt     time.Time `json:"created_at"`
	URLs          []string  `json:"urls"`
	Live          bool      `json:"live"`
}

type client struct {
	base  string
	token string
	http  *http.Client
}

func (c *client) do(ctx context.Context, method, path string, body any, header http.Header) (*http.Response, error) {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, reader)
	if err != nil {
		return nil, err
	}
	for name, values := range header {
		req.Header[name] = values
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 300 {
		defer resp.Body.Close()
		var problem struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&problem)
		if problem.Error == "" {
			problem.Error = resp.Status
		}
		return nil, errors.New(problem.Error)
	}
	return resp, nil
}

func (c *client) call(ctx context.Context, method, path string, body, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	resp, err := c.do(ctx, method, path, body, nil)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if out == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func (c *client) project(ctx context.Context, slug string) (project, error) {
	var p project
	return p, c.call(ctx, http.MethodGet, "/projects/"+url.PathEscape(slug), nil, &p)
}

// follow affiche le journal jusqu'à la fin et renvoie l'état final. Après une
// coupure, il reprend à la dernière ligne reçue.
func (c *client) follow(ctx context.Context, id string, out io.Writer) (string, error) {
	last := ""
	for failures := 0; ; failures++ {
		before := last
		status, err := c.stream(ctx, id, &last, out)
		if err == nil || ctx.Err() != nil {
			return status, err
		}
		if last != before {
			failures = 0 // des lignes sont arrivées : la connexion fonctionne
		}
		if failures >= 5 {
			return "", err
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(time.Second):
		}
	}
}

func (c *client) stream(ctx context.Context, id string, last *string, out io.Writer) (string, error) {
	header := http.Header{}
	if *last != "" {
		header.Set("Last-Event-ID", *last)
	}
	resp, err := c.do(ctx, http.MethodGet, "/deployments/"+url.PathEscape(id)+"/logs", nil, header)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64<<10), 1<<20)
	var eventID, event, data string
	for scanner.Scan() {
		line := scanner.Text()
		if line != "" { // une ligne vide termine l'événement
			name, value, _ := strings.Cut(line, ": ")
			switch name {
			case "id":
				eventID = value
			case "event":
				event = value
			case "data":
				data = value
			}
			continue
		}
		switch event {
		case "line":
			var text string
			if err := json.Unmarshal([]byte(data), &text); err != nil {
				return "", err
			}
			fmt.Fprintln(out, text)
			if eventID != "" {
				*last = eventID
			}
		case "end":
			var end struct {
				Status string `json:"status"`
			}
			return end.Status, json.Unmarshal([]byte(data), &end)
		}
		eventID, event, data = "", "", ""
	}
	if err := scanner.Err(); err != nil {
		return "", err
	}
	return "", io.ErrUnexpectedEOF
}
