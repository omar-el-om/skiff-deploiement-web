import { z } from "zod";

import { hmacSha256, safeEqual } from "./crypto.js";

/** Ce qu'un webhook demande, quel que soit l'hébergeur. */
export type Trigger =
  | { type: "deploy"; prNumber: number | null; sha: string; message: string }
  | { type: "close"; prNumber: number }
  | { type: "ignore"; reason: string };

type Headers = Record<string, string | string[] | undefined>;

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const header = (headers: Headers, name: string) => {
  const value = headers[name];
  return typeof value === "string" ? value : "";
};

export function verifySignature(headers: Headers, body: Buffer, secret: string): boolean {
  const github = header(headers, "x-hub-signature-256");
  if (github) return safeEqual(github, `sha256=${hmacSha256(secret, body)}`);
  const gitlab = header(headers, "x-gitlab-token");
  return gitlab !== "" && safeEqual(gitlab, secret);
}

const githubPush = z.object({
  ref: z.string(),
  after: sha,
  deleted: z.boolean().default(false),
  head_commit: z.object({ message: z.string() }).nullish(),
});
const githubPull = z.object({
  action: z.string(),
  number: z.number().int().positive(),
  pull_request: z.object({
    title: z.string(),
    head: z.object({ sha, repo: z.object({ full_name: z.string() }).nullable() }),
    base: z.object({ repo: z.object({ full_name: z.string() }) }),
  }),
});
const gitlabPush = z.object({
  ref: z.string(),
  checkout_sha: sha.nullable(),
  commits: z.array(z.object({ id: z.string(), message: z.string() })).default([]),
});
const gitlabMerge = z.object({
  object_attributes: z.object({
    iid: z.number().int().positive(),
    action: z.string().optional(),
    oldrev: z.string().optional(),
    title: z.string(),
    source_project_id: z.number(),
    target_project_id: z.number(),
    last_commit: z.object({ id: sha }),
  }),
});

const ignore = (reason: string): Trigger => ({ type: "ignore", reason });
// Le code d'un fork est écrit par un inconnu : il ne doit pas s'exécuter ici
// avec les variables secrètes du projet.
const FORK = ignore("pull request venant d'un fork");

export function parseWebhook(headers: Headers, body: unknown, branch: string): Trigger {
  const event = header(headers, "x-github-event") || header(headers, "x-gitlab-event");
  switch (event) {
    case "push": {
      const p = githubPush.parse(body);
      if (p.deleted || p.ref !== `refs/heads/${branch}`) return ignore("autre branche");
      return { type: "deploy", prNumber: null, sha: p.after, message: firstLine(p.head_commit?.message) };
    }
    case "pull_request": {
      const p = githubPull.parse(body);
      if (p.action === "closed") return { type: "close", prNumber: p.number };
      if (!["opened", "synchronize", "reopened"].includes(p.action)) return ignore(p.action);
      if (p.pull_request.head.repo?.full_name !== p.pull_request.base.repo.full_name) return FORK;
      return {
        type: "deploy", prNumber: p.number, sha: p.pull_request.head.sha,
        message: firstLine(p.pull_request.title),
      };
    }
    case "Push Hook": {
      const p = gitlabPush.parse(body);
      if (!p.checkout_sha || p.ref !== `refs/heads/${branch}`) return ignore("autre branche");
      const commit = p.commits.find((c) => c.id === p.checkout_sha);
      return { type: "deploy", prNumber: null, sha: p.checkout_sha, message: firstLine(commit?.message) };
    }
    case "Merge Request Hook": {
      const mr = gitlabMerge.parse(body).object_attributes;
      if (mr.action === "close" || mr.action === "merge") return { type: "close", prNumber: mr.iid };
      // « update » sans oldrev : seul le titre ou la description a changé.
      const hasNewCode = mr.action === "open" || mr.action === "reopen" || (mr.action === "update" && mr.oldrev);
      if (!hasNewCode) return ignore(mr.action ?? "action inconnue");
      if (mr.source_project_id !== mr.target_project_id) return FORK;
      return { type: "deploy", prNumber: mr.iid, sha: mr.last_commit.id, message: firstLine(mr.title) };
    }
    default:
      return ignore(`événement ${event || "inconnu"}`);
  }
}

const firstLine = (text = "") => (text.split("\n")[0] ?? "").slice(0, 200);
