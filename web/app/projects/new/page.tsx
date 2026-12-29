"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { useAction } from "@/components/useAction";
import { send } from "@/lib/client";
import type { CreatedProject } from "@/lib/types";

export default function NewProject() {
  const [created, setCreated] = useState<CreatedProject | null>(null);
  const { busy, error, act } = useAction();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    void act(async () => setCreated(await send<CreatedProject>("POST", "/projects", fields)));
  }

  if (created) {
    return (
      <div className="stack">
        <h1>{created.slug} est créé</h1>
        <p>Dernière étape : ajoute ce webhook dans les réglages de ton dépôt. Le secret ne sera plus affiché.</p>
        <dl>
          <dt>Adresse</dt><dd className="mono">{created.webhook.url}</dd>
          <dt>Secret</dt><dd className="mono">{created.webhook.secret}</dd>
          <dt>Événements</dt><dd>push et pull request (ou merge request)</dd>
          <dt>Format GitHub</dt><dd className="mono">application/json</dd>
        </dl>
        <div><Link className="button primary" href={`/projects/${created.slug}`}>Aller au projet</Link></div>
      </div>
    );
  }
  return (
    <form onSubmit={submit}>
      <h1>Nouveau projet</h1>
      <label>
        Nom
        <small>Il forme l&apos;adresse du site : minuscules, chiffres et tirets</small>
        <input name="slug" required minLength={3} maxLength={30} pattern="[a-z][a-z0-9\-]*[a-z0-9]" />
      </label>
      <label>
        Dépôt public
        <input name="repo_url" type="url" required placeholder="https://gitlab.com/toi/ton-site" />
      </label>
      <label>
        Branche de production
        <input name="branch" required defaultValue="main" />
      </label>
      <label>
        Dossier de l&apos;application
        <small>Un point si elle est à la racine du dépôt</small>
        <input name="root_dir" required defaultValue="." />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div><button className="primary" disabled={busy}>Créer le projet</button></div>
    </form>
  );
}
