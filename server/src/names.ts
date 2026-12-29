import type { Deployment, Project } from "./db/store.js";

/** Tous les noms sont calculés ici : aucun ne vient directement d'un utilisateur. */
export const productionHost = (slug: string, base: string) => `${slug}.${base}`;
export const previewHost = (slug: string, pr: number, base: string) => `${slug}--pr-${pr}.${base}`;
export const deploymentHost = (slug: string, id: string, base: string) => `${slug}--${id.slice(0, 8)}.${base}`;

export const targetHost = (p: Project, d: Pick<Deployment, "pr_number">, base: string) =>
  d.pr_number === null ? productionHost(p.slug, base) : previewHost(p.slug, d.pr_number, base);

export const containerName = (deploymentId: string) => `skiff-${deploymentId}`;
