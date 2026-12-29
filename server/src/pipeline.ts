import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Config } from "./config.js";
import type { Vault } from "./crypto.js";
import type { Address, Deployment, Project, Store } from "./db/store.js";
import { buildImage } from "./drivers/docker.js";
import type { Runtime } from "./drivers/runtime.js";
import { appFolder, checkout, prepare, ProjectError } from "./drivers/source.js";
import { CommandError } from "./exec.js";
import type { LogStream } from "./logs.js";
import { deploymentHost, productionHost, targetHost } from "./names.js";

export interface Context {
  config: Config;
  store: Store;
  vault: Vault;
  logs: LogStream;
  runtime: Runtime;
}

export const envContext = (projectId: string, key: string) => `env:${projectId}:${key}`;

/**
 * Du commit à l'adresse en ligne. Peut être relancé après l'arrêt brutal d'un
 * worker : chaque étape repart de zéro ou remplace ce qui existe.
 */
export async function deploy(ctx: Context, deploymentId: string): Promise<void> {
  const { store, config } = ctx;
  if (!(await store.move(deploymentId, ["queued", "building", "starting"], "building"))) return;
  const deployment = (await store.deployment(deploymentId))!;
  const project = (await store.project(deployment.project_id))!;

  const env: Record<string, string> = {};
  for (const { key, value } of await store.env(project.id)) {
    env[key] = ctx.vault.decrypt(value, envContext(project.id, key));
  }
  const log = ctx.logs.writer(deploymentId, Object.values(env));

  const replaced = new AbortController();
  const stopWatching = watchReplacement(ctx, deploymentId, replaced);
  const signal = AbortSignal.any([replaced.signal, AbortSignal.timeout(config.BUILD_TIMEOUT_S * 1000)]);
  const folder = await mkdtemp(path.join(tmpdir(), "skiff-"));
  try {
    await release(ctx, project, deployment, env, folder, signal, log);
  } catch (error) {
    await ctx.runtime.stop(deploymentId).catch(() => undefined);
    if (replaced.signal.aborted) {
      await log("Remplacé par un commit plus récent.");
    } else {
      const message = describe(error, signal);
      await log(`Échec : ${message}`);
      await store.move(deploymentId, ["building", "starting"], "failed", message);
      if (!(error instanceof ProjectError || error instanceof CommandError)) throw error;
    }
  } finally {
    stopWatching();
    await rm(folder, { recursive: true, force: true });
    await store.saveLog(deploymentId, await ctx.logs.all(deploymentId));
  }
}

async function release(
  ctx: Context, project: Project, deployment: Deployment, env: Record<string, string>,
  folder: string, signal: AbortSignal, log: (text: string) => Promise<void>,
): Promise<void> {
  const { config, store, runtime } = ctx;
  const base = config.BASE_DOMAIN;

  await log(`Récupération de ${project.repo_url}, commit ${deployment.commit_sha.slice(0, 7)}`);
  await checkout(project.repo_url, deployment.commit_sha, folder, signal);
  const source = await appFolder(folder, project.root_dir);
  const { kind, dockerfile } = await prepare(source);
  await log(`Type détecté : ${kind}`);

  const image = `${config.REGISTRY ?? "skiff"}/${project.slug}:${deployment.id.slice(0, 8)}`;
  await buildImage({ folder: source, dockerfile, image, push: Boolean(config.REGISTRY), signal, onLine: log });

  if (!(await store.move(deployment.id, ["building"], "starting"))) return;
  await log("Démarrage de l'application");
  const address = await runtime.start({ deploymentId: deployment.id, image, env, signal });
  await waitUntilHealthy(runtime, deployment.id, address, config.START_TIMEOUT_S, signal);

  const target = targetHost(project, deployment, base);
  // Écrit avant le changement d'état : le suivi en direct s'arrête dès « ready ».
  await log(`Application prête, publication sur ${target}`);
  const online = await store.publish(deployment.id, address, deploymentHost(project.slug, deployment.id, base), target);
  if (!online) {
    await runtime.stop(deployment.id);
    return;
  }

  const retired = deployment.pr_number === null
    ? await store.retireOldReleases(project.id, productionHost(project.slug, base), config.KEEP_RELEASES)
    : await store.retirePreviews(project.id, deployment.pr_number, target);
  // Un ancien conteneur impossible à arrêter ne remet pas en cause la mise en ligne.
  await stopAll(ctx, retired).catch((error: Error) => log(`Nettoyage incomplet : ${error.message}`));
}

export async function stopAll(ctx: Pick<Context, "runtime">, ids: string[]): Promise<void> {
  const results = await Promise.allSettled(ids.map((id) => ctx.runtime.stop(id)));
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}

/** Interrompt le travail dès qu'un commit plus récent l'a rendu inutile. */
function watchReplacement(ctx: Context, id: string, controller: AbortController): () => void {
  const timer = setInterval(() => {
    void ctx.store.deployment(id).then(
      (d) => { if (!d || d.status === "superseded") controller.abort(); },
      () => undefined, // base momentanément injoignable : on réessaie au prochain tour
    );
  }, 1000);
  return () => clearInterval(timer);
}

async function waitUntilHealthy(
  runtime: Runtime, id: string, address: Address, timeoutS: number, signal: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + timeoutS * 1000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (await responds(address)) return;
    if (!(await runtime.alive(id))) {
      throw new ProjectError(`L'application s'est arrêtée au démarrage.\n${await runtime.output(id)}`.trim());
    }
    await sleep(500, undefined, { signal });
  }
  throw new ProjectError(
    `Aucune réponse après ${timeoutS} s. L'application doit écouter sur 0.0.0.0 et sur le port de la variable PORT.`);
}

/** Une erreur 5xx compte comme « pas prêt », une 404 comme « prêt ». */
function responds({ host, port }: Address): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({ host, port, path: "/", timeout: 2000, agent: false }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 500) < 500);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
    req.end();
  });
}

function describe(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return "Durée maximale dépassée.";
  if (error instanceof ProjectError || error instanceof CommandError) return error.message;
  return "Erreur interne. Le détail est dans les journaux du serveur.";
}
