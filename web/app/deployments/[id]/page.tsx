import type { Metadata } from "next";

import { LiveLog } from "@/components/LiveLog";
import { AutoRefresh } from "@/components/ProjectActions";
import { StatusLabel } from "@/components/StatusLabel";
import { read } from "@/lib/server";
import { IN_PROGRESS, type Deployment } from "@/lib/types";

export const metadata: Metadata = { title: "Déploiement" };

export default async function DeploymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await read<Deployment>(`/deployments/${encodeURIComponent(id)}`);
  return (
    <>
      <AutoRefresh active={IN_PROGRESS.includes(d.status)} />
      <div className="stack">
        <h1>{d.commit_message || "Déploiement"}</h1>
        <p><StatusLabel status={d.status} />{d.live && <span className="live">En ligne</span>}</p>
        <dl>
          <dt>Commit</dt><dd className="mono">{d.commit_sha}</dd>
          <dt>Cible</dt><dd>{d.pr_number === null ? "Production" : `Aperçu de la demande n° ${d.pr_number}`}</dd>
          {d.urls.map((url) => (
            <div key={url} style={{ display: "contents" }}><dt>Adresse</dt><dd><a href={url}>{url}</a></dd></div>
          ))}
        </dl>
        {d.error && <p className="error">{d.error}</p>}
      </div>
      <LiveLog id={d.id} />
    </>
  );
}
