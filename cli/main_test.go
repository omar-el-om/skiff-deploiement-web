package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func server(t *testing.T, handler http.HandlerFunc) *client {
	t.Helper()
	s := httptest.NewServer(handler)
	t.Cleanup(s.Close)
	return &client{base: s.URL, token: "jeton", http: s.Client()}
}

func TestLeJournalReprendApresUneCoupure(t *testing.T) {
	var seen []string
	c := server(t, func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Header.Get("Last-Event-ID"))
		if len(seen) == 1 { // coupé sans événement de fin
			fmt.Fprint(w, "id: 1-0\nevent: line\ndata: \"un\"\n\n")
			return
		}
		fmt.Fprint(w, ": toujours là\n\nid: 2-0\nevent: line\ndata: \"deux\"\n\nevent: end\ndata: {\"status\":\"ready\"}\n\n")
	})
	var out bytes.Buffer
	status, err := c.follow(context.Background(), "x", &out)
	if err != nil || status != "ready" || out.String() != "un\ndeux\n" {
		t.Fatalf("%q %q %v", status, out.String(), err)
	}
	if len(seen) != 2 || seen[1] != "1-0" {
		t.Fatalf("reprise incorrecte : %v", seen)
	}
}

func TestVersionPrecedente(t *testing.T) {
	pr := 4
	all := []deployment{
		{ID: "cassée", Status: "failed"},
		{ID: "actuelle", Status: "ready", Live: true},
		{ID: "aperçu", Status: "ready", PRNumber: &pr},
		{ID: "arrêtée", Status: "stopped"},
		{ID: "bonne", Status: "ready"},
	}
	if got := previous(all); got == nil || got.ID != "bonne" {
		t.Fatalf("obtenu %v", got)
	}
	if got := previous(all[:4]); got != nil {
		t.Fatalf("obtenu %v", got)
	}
}

func TestVariableLueSurLEntreeStandard(t *testing.T) {
	var method, path, body string
	c := server(t, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		method, path, body = r.Method, r.URL.Path, string(raw)
		w.WriteHeader(http.StatusNoContent)
	})
	err := run(context.Background(), c, []string{"env", "set", "site", "CLE"}, strings.NewReader("valeur\n"), io.Discard)
	if err != nil || method != "PUT" || path != "/projects/site/env/CLE" || body != `{"value":"valeur"}` {
		t.Fatalf("%s %s %s %v", method, path, body, err)
	}
}

func TestErreursLisibles(t *testing.T) {
	c := server(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		fmt.Fprint(w, `{"error":"Projet inconnu."}`)
	})
	if err := run(context.Background(), c, []string{"list", "x"}, nil, io.Discard); err == nil || err.Error() != "Projet inconnu." {
		t.Fatalf("obtenu %v", err)
	}
	for _, args := range [][]string{nil, {"inconnue"}, {"deploy"}, {"env", "set"}} {
		if err := run(context.Background(), c, args, nil, io.Discard); err != errUsage {
			t.Errorf("%v : aide attendue, obtenu %v", args, err)
		}
	}
}
