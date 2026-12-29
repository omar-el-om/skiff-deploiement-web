import Link from "next/link";

import { read } from "@/lib/server";
import type { Project } from "@/lib/types";

export default async function Home() {
  const projects = await read<Project[]>("/projects");
  return (
    <>
      <div className="head">
        <h1>Projets</h1>
        <Link href="/projects/new" className="button primary">Nouveau projet</Link>
      </div>
      {projects.length === 0 ? (
        <p>Aucun projet. Ajoute un dépôt GitHub ou GitLab pour le mettre en ligne.</p>
      ) : (
        <ul className="list">
          {projects.map((p) => (
            <li key={p.id}>
              <div className="main">
                <Link href={`/projects/${p.slug}`}>{p.slug}</Link>
                <p className="muted">{p.repo_url.replace("https://", "")}, branche {p.branch}</p>
              </div>
              <a href={p.url}>Ouvrir le site</a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
