export type Status = "queued" | "building" | "starting" | "ready" | "failed" | "superseded" | "stopped";

export interface Deployment {
  id: string;
  pr_number: number | null;
  commit_sha: string;
  commit_message: string;
  status: Status;
  error: string | null;
  created_at: string;
  finished_at: string | null;
  urls: string[];
  live: boolean;
}

export interface Project {
  id: string;
  slug: string;
  repo_url: string;
  branch: string;
  root_dir: string;
  url: string;
}

export interface ProjectDetail extends Project {
  env: string[];
  deployments: Deployment[];
}

export interface CreatedProject extends Project {
  webhook: { url: string; secret: string };
}

export const IN_PROGRESS: readonly Status[] = ["queued", "building", "starting"];
