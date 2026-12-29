"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { send } from "@/lib/client";
import type { Deployment, ProjectDetail } from "@/lib/types";

import { useAction } from "./useAction";

/** Relit la page tant qu'un déploiement est en cours. */
export function AutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}

export function DeployButton({ slug }: { slug: string }) {
  const router = useRouter();
  const { busy, error, act } = useAction();
  return (
    <div className="stack">
      <button className="primary" disabled={busy} onClick={() => void act(async () => {
        const deployment = await send<Deployment>("POST", `/projects/${slug}/deployments`);
        router.push(`/deployments/${deployment.id}`);
      })}>
        Déployer le dernier commit
      </button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

export function PromoteButton({ id }: { id: string }) {
  const router = useRouter();
  const { busy, error, act } = useAction();
  return (
    <>
      <button disabled={busy} onClick={() => void act(async () => {
        await send("POST", `/deployments/${id}/promote`);
        router.refresh();
      })}>
        Remettre en ligne
      </button>
      {error && <span className="error" role="alert">{error}</span>}
    </>
  );
}

export function EnvEditor({ project }: { project: ProjectDetail }) {
  const router = useRouter();
  const { busy, error, act } = useAction();

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void act(async () => {
      await send("PUT", `/projects/${project.slug}/env/${encodeURIComponent(String(data.get("key")))}`, { value: data.get("value") });
      form.reset();
      router.refresh();
    });
  }
  return (
    <section className="stack">
      <h2>Variables d&apos;environnement</h2>
      <p className="muted">Chiffrées et jamais réaffichées. Un changement s&apos;applique au prochain déploiement.</p>
      {project.env.length > 0 && (
        <ul className="list">
          {project.env.map((key) => (
            <li key={key}>
              <code className="main">{key}</code>
              <button className="danger" disabled={busy} aria-label={`Supprimer ${key}`} onClick={() => void act(async () => {
                await send("DELETE", `/projects/${project.slug}/env/${key}`);
                router.refresh();
              })}>
                Supprimer
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="inline" onSubmit={add}>
        <input name="key" aria-label="Nom de la variable" placeholder="NOM" required pattern="[A-Z_][A-Z0-9_]*" title="Majuscules, chiffres et _" />
        <input name="value" aria-label="Valeur" placeholder="Valeur" type="password" autoComplete="off" />
        <button disabled={busy}>Ajouter</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

export function DeleteProject({ slug }: { slug: string }) {
  const [typed, setTyped] = useState("");
  const { busy, error, act } = useAction();
  return (
    <section className="stack">
      <h2>Supprimer le projet</h2>
      <p className="muted">Le site et ses aperçus s&apos;arrêtent tout de suite. Le dépôt Git n&apos;est pas touché.</p>
      <form className="inline" onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          await send("DELETE", `/projects/${slug}`);
          window.location.assign("/");
        });
      }}>
        <input aria-label={`Écris ${slug} pour confirmer`} placeholder={`Écris ${slug} pour confirmer`} value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button className="danger" disabled={busy || typed !== slug}>Supprimer</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
