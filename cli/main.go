// Commande skiff : déploie et revient en arrière depuis le terminal.
package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"text/tabwriter"
)

const usage = `Utilisation : skiff <commande>

  projects                    liste les projets
  list <projet>               liste les déploiements
  deploy <projet>             déploie le dernier commit et suit le journal
  logs <déploiement>          affiche un journal
  rollback <projet>           remet en ligne la version précédente
  env set <projet> <NOM>      enregistre une variable, lue sur l'entrée standard
  env rm <projet> <NOM>       supprime une variable

Variables : SKIFF_API (http://localhost:4000 par défaut), SKIFF_TOKEN`

var errUsage = errors.New(usage)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	base := os.Getenv("SKIFF_API")
	if base == "" {
		base = "http://localhost:4000"
	}
	c := &client{base: strings.TrimRight(base, "/"), token: os.Getenv("SKIFF_TOKEN"), http: &http.Client{}}
	if err := run(ctx, c, os.Args[1:], os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, c *client, args []string, in io.Reader, out io.Writer) error {
	command := strings.Join(args[:min(1, len(args))], "")
	switch {
	case command == "projects" && len(args) == 1:
		var projects []project
		if err := c.call(ctx, http.MethodGet, "/projects", nil, &projects); err != nil {
			return err
		}
		table := tabwriter.NewWriter(out, 0, 4, 2, ' ', 0)
		for _, p := range projects {
			fmt.Fprintf(table, "%s\t%s\n", p.Slug, p.URL)
		}
		return table.Flush()
	case command == "list" && len(args) == 2:
		return list(ctx, c, args[1], out)
	case command == "deploy" && len(args) == 2:
		var d deployment
		if err := c.call(ctx, http.MethodPost, "/projects/"+url.PathEscape(args[1])+"/deployments", nil, &d); err != nil {
			return err
		}
		return watch(ctx, c, d.ID, out)
	case command == "logs" && len(args) == 2:
		_, err := c.follow(ctx, args[1], out)
		return err
	case command == "rollback" && len(args) == 2:
		return rollback(ctx, c, args[1], out)
	case command == "env" && len(args) == 4:
		path := "/projects/" + url.PathEscape(args[2]) + "/env/" + url.PathEscape(args[3])
		switch args[1] {
		case "set":
			// Pas en argument : la valeur resterait dans l'historique du terminal.
			value, err := bufio.NewReader(in).ReadString('\n')
			if err != nil && !errors.Is(err, io.EOF) {
				return err
			}
			return c.call(ctx, http.MethodPut, path, map[string]string{"value": strings.TrimRight(value, "\r\n")}, nil)
		case "rm":
			return c.call(ctx, http.MethodDelete, path, nil, nil)
		}
	}
	return errUsage
}

func list(ctx context.Context, c *client, slug string, out io.Writer) error {
	p, err := c.project(ctx, slug)
	if err != nil {
		return err
	}
	table := tabwriter.NewWriter(out, 0, 4, 2, ' ', 0)
	for _, d := range p.Deployments {
		target := "production"
		if d.PRNumber != nil {
			target = fmt.Sprintf("aperçu %d", *d.PRNumber)
		}
		live := ""
		if d.Live {
			live = "en ligne"
		}
		fmt.Fprintf(table, "%s\t%s\t%s\t%s\t%s\t%s\n",
			d.ID, d.CommitSHA[:min(7, len(d.CommitSHA))], target, d.Status, live, d.CommitMessage)
	}
	return table.Flush()
}

func watch(ctx context.Context, c *client, id string, out io.Writer) error {
	status, err := c.follow(ctx, id, out)
	if err != nil {
		return err
	}
	if status != "ready" {
		return fmt.Errorf("déploiement terminé avec l'état « %s »", status)
	}
	var d deployment
	if err := c.call(ctx, http.MethodGet, "/deployments/"+url.PathEscape(id), nil, &d); err != nil {
		return err
	}
	for _, u := range d.URLs {
		fmt.Fprintln(out, "En ligne :", u)
	}
	return nil
}

func rollback(ctx context.Context, c *client, slug string, out io.Writer) error {
	p, err := c.project(ctx, slug)
	if err != nil {
		return err
	}
	target := previous(p.Deployments)
	if target == nil {
		return errors.New("aucune version précédente encore active")
	}
	if err := c.call(ctx, http.MethodPost, "/deployments/"+url.PathEscape(target.ID)+"/promote", nil, nil); err != nil {
		return err
	}
	fmt.Fprintf(out, "Version %s remise en ligne : %s\n", target.CommitSHA[:min(7, len(target.CommitSHA))], p.URL)
	return nil
}

// previous renvoie la version prête qui vient juste avant celle en ligne.
// La liste va de la plus récente à la plus ancienne.
func previous(all []deployment) *deployment {
	afterLive := false
	for i, d := range all {
		if d.PRNumber != nil {
			continue
		}
		if afterLive && d.Status == "ready" {
			return &all[i]
		}
		afterLive = afterLive || d.Live
	}
	return nil
}
