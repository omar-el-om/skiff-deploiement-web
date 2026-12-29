import { readdir, readFile } from "node:fs/promises";

import pg from "pg";

export type Status = "queued" | "building" | "starting" | "ready" | "failed" | "superseded" | "stopped";
export const FINAL: readonly Status[] = ["ready", "failed", "superseded", "stopped"];

export interface Project {
  id: string;
  slug: string;
  repo_url: string;
  branch: string;
  root_dir: string;
  webhook_secret: Buffer;
  created_at: Date;
}

export interface Deployment {
  id: string;
  seq: string;
  project_id: string;
  pr_number: number | null;
  commit_sha: string;
  commit_message: string;
  status: Status;
  error: string | null;
  host: string | null;
  port: number | null;
  created_at: Date;
  finished_at: Date | null;
  /** Noms de domaine qui mènent à ce déploiement. */
  hostnames: string[];
}

export interface Address {
  host: string;
  port: number;
}

const DEPLOYMENT = `d.id, d.seq, d.project_id, d.pr_number, d.commit_sha, d.commit_message, d.status,
  d.error, d.host, d.port, d.created_at, d.finished_at,
  ARRAY(SELECT hostname FROM route r WHERE r.deployment_id = d.id ORDER BY length(hostname)) AS hostnames`;

export class Store {
  constructor(readonly pool: pg.Pool) {}

  static connect(url: string, max = 10): Store {
    const pool = new pg.Pool({ connectionString: url, max });
    // Sans cet écouteur, une connexion inactive coupée arrêterait tout le processus.
    pool.on("error", (error) => console.error("connexion PostgreSQL perdue :", error.message));
    return new Store(pool);
  }

  async migrate(folder = new URL("../../migrations/", import.meta.url)): Promise<void> {
    await this.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(903211)");
      await tx.query("CREATE TABLE IF NOT EXISTS schema_migration (name TEXT PRIMARY KEY)");
      for (const name of (await readdir(folder)).filter((f) => f.endsWith(".sql")).sort()) {
        const { rowCount } = await tx.query(
          "INSERT INTO schema_migration VALUES ($1) ON CONFLICT DO NOTHING", [name]);
        if (rowCount) await tx.query(await readFile(new URL(name, folder), "utf8"));
      }
    });
  }

  private async transaction<T>(work: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      client.release();
      return result;
    } catch (error) {
      // Connexion dans un état inconnu : on la ferme au lieu de la rendre au groupe.
      await client.query("ROLLBACK").then(() => client.release(), (e: Error) => client.release(e));
      throw error;
    }
  }

  // Projets

  async createProject(p: Omit<Project, "created_at">): Promise<Project | null> {
    const { rows } = await this.pool.query<Project>(
      `INSERT INTO project (id, slug, repo_url, branch, root_dir, webhook_secret)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (slug) DO NOTHING RETURNING *`,
      [p.id, p.slug, p.repo_url, p.branch, p.root_dir, p.webhook_secret]);
    return rows[0] ?? null;
  }

  async projects(): Promise<Project[]> {
    return (await this.pool.query<Project>("SELECT * FROM project ORDER BY slug")).rows;
  }

  /** Accepte l'identifiant ou le nom court. */
  async project(ref: string): Promise<Project | null> {
    const { rows } = await this.pool.query<Project>(
      "SELECT * FROM project WHERE id::text = $1 OR slug = $1", [ref]);
    return rows[0] ?? null;
  }

  async deleteProject(id: string): Promise<void> {
    await this.pool.query("DELETE FROM project WHERE id = $1", [id]);
  }

  async setEnv(projectId: string, key: string, value: Buffer): Promise<void> {
    await this.pool.query(
      `INSERT INTO env_var VALUES ($1, $2, $3)
       ON CONFLICT (project_id, key) DO UPDATE SET value = excluded.value`, [projectId, key, value]);
  }

  async deleteEnv(projectId: string, key: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      "DELETE FROM env_var WHERE project_id = $1 AND key = $2", [projectId, key]);
    return rowCount === 1;
  }

  async env(projectId: string): Promise<{ key: string; value: Buffer }[]> {
    return (await this.pool.query<{ key: string; value: Buffer }>(
      "SELECT key, value FROM env_var WHERE project_id = $1 ORDER BY key", [projectId])).rows;
  }

  // Déploiements

  /** Crée un déploiement et écarte ceux, plus anciens, de la même cible encore en cours. */
  async createDeployment(projectId: string, prNumber: number | null, sha: string, message: string,
  ): Promise<Deployment> {
    return this.transaction(async (tx) => {
      // Un seul créateur à la fois par projet : l'ordre des numéros est sûr.
      await tx.query("SELECT 1 FROM project WHERE id = $1 FOR UPDATE", [projectId]);
      await tx.query(
        `UPDATE deployment SET status = 'superseded', finished_at = now()
         WHERE project_id = $1 AND pr_number IS NOT DISTINCT FROM $2
           AND status IN ('queued', 'building', 'starting')`, [projectId, prNumber]);
      const { rows } = await tx.query<Deployment>(
        `INSERT INTO deployment AS d (project_id, pr_number, commit_sha, commit_message)
         VALUES ($1, $2, $3, $4) RETURNING ${DEPLOYMENT}`, [projectId, prNumber, sha, message]);
      return rows[0]!;
    });
  }

  async deployment(id: string): Promise<Deployment | null> {
    const { rows } = await this.pool.query<Deployment>(
      `SELECT ${DEPLOYMENT} FROM deployment d WHERE d.id::text = $1`, [id]);
    return rows[0] ?? null;
  }

  async deployments(projectId: string, limit = 30): Promise<Deployment[]> {
    return (await this.pool.query<Deployment>(
      `SELECT ${DEPLOYMENT} FROM deployment d WHERE d.project_id = $1 ORDER BY d.seq DESC LIMIT $2`,
      [projectId, limit])).rows;
  }

  /** Change l'état seulement s'il est encore l'un de `from`. Renvoie false sinon. */
  async move(id: string, from: readonly Status[], to: Status, error: string | null = null): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE deployment SET status = $3::text, error = $4,
              finished_at = CASE WHEN $3::text = ANY($5) THEN now() END
       WHERE id = $1 AND status = ANY($2)`, [id, from, to, error, FINAL]);
    return rowCount === 1;
  }

  /**
   * Rend un déploiement visible. L'adresse principale n'est changée que si aucun
   * déploiement plus récent n'est déjà en ligne : un build lent ne remplace
   * jamais une version plus neuve.
   */
  async publish(id: string, address: Address, ownHostname: string, targetHostname: string): Promise<boolean> {
    return this.transaction(async (tx) => {
      const { rows: [d] } = await tx.query<Deployment>(
        "SELECT project_id, pr_number, seq FROM deployment WHERE id = $1", [id]);
      if (!d) return false;
      await tx.query("SELECT 1 FROM project WHERE id = $1 FOR UPDATE", [d.project_id]);
      const { rowCount } = await tx.query(
        `UPDATE deployment SET status = 'ready', host = $2, port = $3, finished_at = now()
         WHERE id = $1 AND status = 'starting'`, [id, address.host, address.port]);
      if (!rowCount) return false;
      await setRoute(tx, ownHostname, d.project_id, id);
      const { rows: newer } = await tx.query(
        `SELECT 1 FROM deployment WHERE project_id = $1 AND pr_number IS NOT DISTINCT FROM $2
           AND seq > $3 AND status = 'ready' LIMIT 1`, [d.project_id, d.pr_number, d.seq]);
      if (newer.length === 0) await setRoute(tx, targetHostname, d.project_id, id);
      return true;
    });
  }

  /** Met en production un déploiement déjà prêt : c'est aussi le retour en arrière. */
  async promote(id: string, hostname: string): Promise<boolean> {
    return this.transaction(async (tx) => {
      const { rows: [d] } = await tx.query<{ project_id: string }>(
        `SELECT project_id FROM deployment
         WHERE id = $1 AND status = 'ready' AND pr_number IS NULL FOR UPDATE`, [id]);
      if (!d) return false;
      await setRoute(tx, hostname, d.project_id, id);
      return true;
    });
  }

  async resolve(hostname: string): Promise<Address | null> {
    const { rows } = await this.pool.query<Address>(
      `SELECT d.host, d.port FROM route r JOIN deployment d ON d.id = r.deployment_id
       WHERE r.hostname = $1 AND d.status = 'ready'`, [hostname]);
    return rows[0] ?? null;
  }

  /** Marque comme arrêtées les versions de production trop anciennes, sauf celle en ligne. */
  async retireOldReleases(projectId: string, productionHostname: string, keep: number): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `UPDATE deployment SET status = 'stopped' WHERE id IN (
         SELECT id FROM deployment
         WHERE project_id = $1 AND pr_number IS NULL AND status = 'ready'
         ORDER BY seq DESC OFFSET $2)
       AND id NOT IN (SELECT deployment_id FROM route WHERE hostname = $3) RETURNING id`,
      [projectId, keep, productionHostname]);
    return this.dropRoutes(rows.map((r) => r.id));
  }

  /** Arrête tous les aperçus d'une pull request, ou seulement ceux qui ne servent plus. */
  async retirePreviews(projectId: string, prNumber: number, keepHostname: string | null): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `UPDATE deployment SET finished_at = coalesce(finished_at, now()),
              status = CASE WHEN status = 'ready' THEN 'stopped' ELSE 'superseded' END
       WHERE project_id = $1 AND pr_number = $2
         AND (status = 'ready' OR ($3::text IS NULL AND status IN ('queued', 'building', 'starting')))
         AND id NOT IN (SELECT deployment_id FROM route WHERE hostname = $3)
       RETURNING id`, [projectId, prNumber, keepHostname]);
    return this.dropRoutes(rows.map((r) => r.id));
  }

  private async dropRoutes(ids: string[]): Promise<string[]> {
    if (ids.length) await this.pool.query("DELETE FROM route WHERE deployment_id = ANY($1)", [ids]);
    return ids;
  }

  async saveLog(id: string, log: string): Promise<void> {
    await this.pool.query("UPDATE deployment SET log = $2 WHERE id = $1", [id, log]);
  }

  async savedLog(id: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ log: string | null }>(
      "SELECT log FROM deployment WHERE id = $1", [id]);
    return rows[0]?.log ?? null;
  }
}

async function setRoute(tx: pg.PoolClient, hostname: string, projectId: string, id: string): Promise<void> {
  await tx.query(
    `INSERT INTO route VALUES ($1, $2, $3)
     ON CONFLICT (hostname) DO UPDATE SET deployment_id = excluded.deployment_id`,
    [hostname, projectId, id]);
}
