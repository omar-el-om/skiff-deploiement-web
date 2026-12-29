import type { Metadata } from "next";
import Link from "next/link";

import { AutoRefresh, DeleteProject, DeployButton, EnvEditor, PromoteButton } from "@/components/ProjectActions";
import { StatusLabel } from "@/components/StatusLabel";
import { read } from "@/lib/server";
import { IN_PROGRESS, type ProjectDetail } from "@/lib/types";

type Props = { params: Promise<{ slug: string }> };

const date = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: process.env.TZ ?? "Europe/Paris" });

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await params).slug };
}

export default async function ProjectPage({ params }: Props) {
  const { slug } = await params;
  const project = await read<ProjectDetail>(`/projects/${encodeURIComponent(slug)}`);
  return (
    <>
      <AutoRefresh active={project.deployments.some((d) => IN_PROGRESS.includes(d.status))} />
      <div className="head">
        <div className="stack">
          <h1>{project.slug}</h1>
          <p><a href={project.url}>{project.url}</a></p>
          <p className="muted">{project.repo_url.replace("https://", "")}, branche {project.branch}</p>
        </div>
        <DeployButton slug={project.slug} />
      </div>

      <section className="stack">
        <h2>Déploiements</h2>
        {project.deployments.length === 0 ? (
          <p>Aucun déploiement. Envoie un commit ou lance le premier avec le bouton ci-dessus.</p>
        ) : (
          <ul className="list">
            {project.deployments.map((d) => (
              <li key={d.id}>
                <div className="main">
                  <Link href={`/deployments/${d.id}`}>{d.commit_message || d.commit_sha.slice(0, 7)}</Link>
                  {d.live && <span className="live">En ligne</span>}
                  <p className="muted">
                    <span className="mono">{d.commit_sha.slice(0, 7)}</span>
                    {d.pr_number === null ? ", production, " : `, aperçu n° ${d.pr_number}, `}
                    {date.format(new Date(d.created_at))}
                  </p>
                </div>
                <div className="actions">
                  <StatusLabel status={d.status} />
                  {d.status === "ready" && d.urls[0] && <a href={d.urls[0]}>Ouvrir</a>}
                  {d.status === "ready" && d.pr_number === null && !d.live && <PromoteButton id={d.id} />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <EnvEditor project={project} />
      <DeleteProject slug={project.slug} />
    </>
  );
}
