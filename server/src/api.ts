import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { z } from "zod";

import { loadConfig, type Config } from "./config.js";
import { safeEqual, Vault } from "./crypto.js";
import { FINAL, Store, type Deployment, type Project } from "./db/store.js";
import { latestCommit, ProjectError } from "./drivers/source.js";
import { LogStream } from "./logs.js";
import { productionHost } from "./names.js";
import { envContext } from "./pipeline.js";
import { Jobs, redisOptions } from "./queue.js";
import { parseWebhook, verifySignature, type Trigger } from "./webhooks.js";

export interface ApiDeps {
  config: Config;
  store: Store;
  vault: Vault;
  logs: LogStream;
  jobs: Jobs;
}

class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

const secretContext = (projectId: string) => `webhook:${projectId}`;

export function buildApi({ config, store, vault, logs, jobs }: ApiDeps): FastifyInstance {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info", redact: ["req.headers.authorization"] },
    bodyLimit: 5 * 1024 * 1024, forceCloseConnections: true });

  const repoUrl = z.url({ protocol: /^https$/ }).refine((value) => {
    const url = new URL(value);
    return config.GIT_HOSTS.includes(url.hostname) && !url.username && !url.password && !url.port;
  }, `Dépôt public en https sur : ${config.GIT_HOSTS.join(", ")}`);
  const newProject = z.object({
    slug: z.string().regex(/^[a-z][a-z0-9-]{1,28}[a-z0-9]$/, "3 à 30 lettres minuscules, chiffres ou tirets")
      .refine((s) => !s.includes("--"), "deux tirets de suite sont réservés"),
    repo_url: repoUrl,
    branch: z.string().regex(/^(?!-)[\w./-]{1,100}$/, "nom de branche incorrect").default("main"),
    root_dir: z.string().regex(/^(?!-)[\w./-]{1,200}$/).refine((d) => !d.split("/").includes(".."), "« .. » interdit").default("."),
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, req, reply) => {
    if (error instanceof z.ZodError) {
      const text = error.issues.map((i) => (i.path.length ? `${i.path.join(".")} : ${i.message}` : i.message)).join("\n");
      return reply.code(422).send({ error: text });
    }
    if (error instanceof ProjectError) return reply.code(422).send({ error: error.message });
    const status = error.statusCode ?? 500;
    if (status >= 500) req.log.error(error);
    return reply.code(status).send({ error: status >= 500 ? "Erreur interne." : error.message });
  });

  app.get("/healthz", async () => {
    await store.pool.query("SELECT 1");
    return { ok: true };
  });

  const url = (hostname: string) => {
    const port = config.PUBLIC_APPS_PORT;
    return `${config.PUBLIC_APPS_SCHEME}://${hostname}${port ? `:${port}` : ""}`;
  };
  const viewDeployment = (d: Deployment, project: Project) => ({
    id: d.id, pr_number: d.pr_number, commit_sha: d.commit_sha, commit_message: d.commit_message,
    status: d.status, error: d.error, created_at: d.created_at, finished_at: d.finished_at,
    urls: d.hostnames.map(url),
    live: d.hostnames.includes(productionHost(project.slug, config.BASE_DOMAIN)),
  });
  const viewProject = (p: Project) => ({
    id: p.id, slug: p.slug, repo_url: p.repo_url, branch: p.branch, root_dir: p.root_dir, created_at: p.created_at,
    url: url(productionHost(p.slug, config.BASE_DOMAIN)),
  });

  const findProject = async (ref: string) => {
    const project = await store.project(ref);
    if (!project) throw new HttpError(404, "Projet inconnu.");
    return project;
  };
  const findDeployment = async (id: string) => {
    const deployment = await store.deployment(id);
    if (!deployment) throw new HttpError(404, "Déploiement inconnu.");
    return deployment;
  };

  async function launch(project: Project, prNumber: number | null, sha: string, message: string) {
    const deployment = await store.createDeployment(project.id, prNumber, sha, message);
    await jobs.deploy(deployment.id);
    return deployment;
  }

  // Webhooks : authentifiés par signature, pas par jeton d'administration.
  app.register(async (hooks) => {
    // Le corps brut est nécessaire : la signature porte sur les octets exacts.
    hooks.removeAllContentTypeParsers();
    hooks.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

    hooks.post<{ Params: { id: string }; Body: Buffer }>("/hooks/:id", async (req, reply) => {
      const project = await store.project(req.params.id);
      const secret = project && vault.decrypt(project.webhook_secret, secretContext(project.id));
      // Même réponse dans les deux cas : on ne révèle pas quels projets existent.
      if (!project || !secret || !Buffer.isBuffer(req.body) || !verifySignature(req.headers, req.body, secret)) {
        throw new HttpError(401, "Signature incorrecte.");
      }
      let payload: unknown;
      try {
        payload = JSON.parse(req.body.toString("utf8"));
      } catch {
        throw new HttpError(400, "JSON incorrect.");
      }
      const trigger: Trigger = parseWebhook(req.headers, payload, project.branch);
      if (trigger.type === "ignore") return { ignored: trigger.reason };
      if (trigger.type === "close") {
        await jobs.stop(await store.retirePreviews(project.id, trigger.prNumber, null));
        return { closed: trigger.prNumber };
      }
      const deployment = await launch(project, trigger.prNumber, trigger.sha, trigger.message);
      return reply.code(202).send({ deployment_id: deployment.id });
    });
  });

  // Administration
  app.register(async (admin) => {
    admin.addHook("onRequest", async (req) => {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
      if (!safeEqual(token, config.ADMIN_TOKEN)) throw new HttpError(401, "Jeton absent ou incorrect.");
    });

    admin.get("/projects", async () => (await store.projects()).map(viewProject));

    admin.post("/projects", async (req, reply) => {
      const input = newProject.parse(req.body);
      const id = randomUUID();
      const secret = randomBytes(32).toString("hex");
      const project = await store.createProject({ id, ...input, webhook_secret: vault.encrypt(secret, secretContext(id)) });
      if (!project) throw new HttpError(409, "Ce nom est déjà pris.");
      return reply.code(201).send({
        ...viewProject(project),
        // Montré une seule fois, à copier dans GitHub ou GitLab.
        webhook: { url: `${config.PUBLIC_API_URL}/hooks/${id}`, secret },
      });
    });

    admin.get<{ Params: { ref: string } }>("/projects/:ref", async (req) => {
      const project = await findProject(req.params.ref);
      const [deployments, env] = await Promise.all([store.deployments(project.id), store.env(project.id)]);
      return {
        ...viewProject(project),
        // Les valeurs ne ressortent jamais : seulement les noms.
        env: env.map((v) => v.key),
        deployments: deployments.map((d) => viewDeployment(d, project)),
      };
    });

    admin.delete<{ Params: { ref: string } }>("/projects/:ref", async (req, reply) => {
      const project = await findProject(req.params.ref);
      const all = await store.deployments(project.id, 10_000);
      await jobs.stop(all.filter((d) => !["stopped", "superseded", "failed"].includes(d.status)).map((d) => d.id));
      await store.deleteProject(project.id);
      return reply.code(204).send();
    });

    admin.put<{ Params: { ref: string; key: string } }>("/projects/:ref/env/:key", async (req, reply) => {
      const project = await findProject(req.params.ref);
      const key = z.string().regex(/^[A-Z_][A-Z0-9_]{0,63}$/, "majuscules, chiffres et _").parse(req.params.key);
      if (key === "PORT") throw new HttpError(422, "PORT est réservé.");
      const { value } = z.object({ value: z.string().max(4000).regex(/^[^\r\n\0]*$/, "une seule ligne") }).parse(req.body);
      await store.setEnv(project.id, key, vault.encrypt(value, envContext(project.id, key)));
      return reply.code(204).send();
    });

    admin.delete<{ Params: { ref: string; key: string } }>("/projects/:ref/env/:key", async (req, reply) => {
      const project = await findProject(req.params.ref);
      if (!(await store.deleteEnv(project.id, req.params.key))) throw new HttpError(404, "Variable inconnue.");
      return reply.code(204).send();
    });

    admin.post<{ Params: { ref: string } }>("/projects/:ref/deployments", async (req, reply) => {
      const project = await findProject(req.params.ref);
      const sha = await latestCommit(project.repo_url, project.branch);
      const deployment = await launch(project, null, sha, "Déploiement manuel");
      return reply.code(202).send(viewDeployment(deployment, project));
    });

    admin.get<{ Params: { id: string } }>("/deployments/:id", async (req) => {
      const deployment = await findDeployment(req.params.id);
      return viewDeployment(deployment, await findProject(deployment.project_id));
    });

    admin.post<{ Params: { id: string } }>("/deployments/:id/promote", async (req) => {
      const deployment = await findDeployment(req.params.id);
      const project = await findProject(deployment.project_id);
      if (!(await store.promote(deployment.id, productionHost(project.slug, config.BASE_DOMAIN)))) {
        throw new HttpError(409, "Seule une version de production encore active peut être remise en ligne.");
      }
      return viewDeployment(await findDeployment(deployment.id), project);
    });

    /** Journal en direct (Server-Sent Events). Le navigateur reprend seul après une coupure. */
    admin.get<{ Params: { id: string } }>("/deployments/:id/logs", async (req, reply) => {
      await findDeployment(req.params.id);
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" });
      let closed = false;
      res.on("close", () => { closed = true; });
      const send = (event: string, data: unknown, id?: string) =>
        res.write(`${id ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

      const lastId = req.headers["last-event-id"];
      let after = typeof lastId === "string" && /^\d+-\d+$/.test(lastId) ? lastId : null;
      try {
        for (let beat = 0; !closed; beat++) {
          // L'état est lu avant les lignes : aucune ne manque à la fin.
          const deployment = await store.deployment(req.params.id);
          const lines = await logs.read(req.params.id, after);
          for (const line of lines) send("line", line.text, line.id);
          after = lines.at(-1)?.id ?? after;
          if (!deployment || (FINAL.includes(deployment.status) && lines.length === 0)) {
            if (after === null) for (const l of ((await store.savedLog(req.params.id)) ?? "").split("\n")) send("line", l);
            send("end", { status: deployment?.status ?? "stopped" });
            break;
          }
          if (beat % 30 === 29) res.write(": toujours là\n\n");
          if (lines.length === 0) await sleep(500);
        }
      } catch (error) {
        req.log.error(error);
      }
      res.end();
    });
  });

  return app;
}

if (import.meta.main) {
  const config = loadConfig();
  const store = Store.connect(config.DATABASE_URL);
  await store.migrate();
  const redis = new Redis(redisOptions(config.REDIS_URL));
  const jobs = new Jobs(config.REDIS_URL);
  const app = buildApi({ config, store, jobs, vault: new Vault(config.ENCRYPTION_KEY), logs: new LogStream(redis) });
  await app.listen({ host: "0.0.0.0", port: config.API_PORT });

  const stop = async () => {
    await app.close();
    await jobs.close();
    redis.disconnect();
    await store.pool.end();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
