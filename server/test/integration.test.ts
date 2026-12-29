/** Parcours complet : vrai dépôt Git, vrais conteneurs, vrais PostgreSQL et Redis. */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Worker } from "bullmq";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/13";
process.env.GIT_ALLOW_PROTOCOL = "file";
process.env.LOG_LEVEL = "silent";

const { buildApi } = await import("../src/api.js");
const { loadConfig } = await import("../src/config.js");
const { hmacSha256, Vault } = await import("../src/crypto.js");
const { Store } = await import("../src/db/store.js");
const { DockerRuntime } = await import("../src/drivers/docker.js");
const { LogStream } = await import("../src/logs.js");
const { createProxy } = await import("../src/proxy.js");
const { Jobs, redisOptions } = await import("../src/queue.js");
const { startWorker } = await import("../src/worker.js");

const ADMIN = { authorization: `Bearer ${"t".repeat(24)}` };
const SECRET = "secret-du-webhook";

describe.skipIf(!DATABASE_URL)("mise en ligne", () => {
  let store: InstanceType<typeof Store>;
  let api: FastifyInstance;
  let worker: Worker;
  let jobs: InstanceType<typeof Jobs>;
  let redis: Redis;
  let proxy: ReturnType<typeof createProxy>;
  let repo: string;
  const projectId = randomUUID();

  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim();
  const commit = async (files: Record<string, string>, message = "modification") => {
    for (const [name, content] of Object.entries(files)) await writeFile(path.join(repo, name), content);
    git("add", "-A");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  const visit = (host: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      get({ port: (proxy.address() as AddressInfo).port, headers: { host }, agent: false }, async (res) => {
        let body = "";
        for await (const chunk of res) body += chunk;
        resolve({ status: res.statusCode!, body });
      }).on("error", reject);
    });
  const hook = (event: string, payload: object, secret = SECRET) => {
    const body = JSON.stringify(payload);
    return api.inject({
      method: "POST", url: `/hooks/${projectId}`, body,
      headers: { "content-type": "application/json", "x-github-event": event,
        "x-hub-signature-256": `sha256=${hmacSha256(secret, Buffer.from(body))}` },
    });
  };
  const push = async (sha: string) =>
    (await hook("push", { ref: "refs/heads/main", after: sha, head_commit: { message: "push" } })).json().deployment_id as string;
  const pull = (action: string, sha: string) => hook("pull_request", {
    action, number: 5, pull_request: { title: "Essai", head: { sha, repo: { full_name: "a/b" } }, base: { repo: { full_name: "a/b" } } } });
  const finished = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      const d = await store.deployment(id);
      if (d && !["queued", "building", "starting"].includes(d.status)) return d;
      await sleep(200);
    }
    throw new Error("déploiement trop long");
  };
  const running = (id: string) =>
    execFileSync("docker", ["ps", "-aq", "--filter", `name=skiff-${id}`], { encoding: "utf8" }).trim() !== "";

  /** Le nettoyage a lieu juste après la mise en ligne : on lui laisse un instant. */
  const until = async (check: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 50; i++) {
      if (await check()) return true;
      await sleep(200);
    }
    return false;
  };

  beforeAll(async () => {
    const config = loadConfig({
      DATABASE_URL, REDIS_URL, ADMIN_TOKEN: "t".repeat(24), ENCRYPTION_KEY: "1".repeat(64),
      BASE_DOMAIN: "test", KEEP_RELEASES: "2", START_TIMEOUT_S: "15",
    });
    store = Store.connect(DATABASE_URL!);
    await store.migrate();
    await store.pool.query("TRUNCATE project CASCADE");
    redis = new Redis(redisOptions(REDIS_URL));
    await redis.flushdb();
    jobs = new Jobs(REDIS_URL, "skiff-test");
    const vault = new Vault(config.ENCRYPTION_KEY);
    const logs = new LogStream(redis);
    api = buildApi({ config, store, vault, logs, jobs });
    worker = startWorker({ config, store, vault, logs, runtime: new DockerRuntime({ memoryMb: 128, cpus: 1 }, "") }, "skiff-test");
    proxy = createProxy((name) => store.resolve(name));
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));

    repo = await mkdtemp(path.join(tmpdir(), "skiff-repo-"));
    git("init", "-q", "-b", "main");
    git("config", "uploadpack.allowAnySHA1InWant", "true");
    await cp(new URL("../../examples/static-site", import.meta.url), repo, { recursive: true });
    await store.createProject({
      id: projectId, slug: "site", repo_url: `file://${repo}`, branch: "main", root_dir: ".",
      webhook_secret: vault.encrypt(SECRET, `webhook:${projectId}`),
    });
  });

  afterAll(async () => {
    if (!store) return;
    await worker.close();
    for (const d of await store.deployments(projectId, 100)) {
      execFileSync("docker", ["rm", "-f", `skiff-${d.id}`], { stdio: "ignore" });
    }
    proxy.closeAllConnections();
    proxy.close();
    await api.close();
    await jobs.close();
    redis.disconnect();
    await store.pool.end();
    await rm(repo, { recursive: true, force: true });
  });

  let first: string;
  let second: string;

  it("met un site statique en ligne après un push", async () => {
    first = await push(await commit({ "index.html": "<h1>version 1</h1>" }));
    expect(await finished(first)).toMatchObject({ status: "ready", error: null });
    expect((await visit("site.test")).body).toContain("version 1");
    // Chaque version garde aussi sa propre adresse.
    expect((await visit(`site--${first.slice(0, 8)}.test`)).body).toContain("version 1");
  });

  it("publie la version 2 puis revient à la 1 sans reconstruire", async () => {
    second = await push(await commit({ "index.html": "<h1>version 2</h1>" }));
    await finished(second);
    expect((await visit("site.test")).body).toContain("version 2");

    const started = Date.now();
    const back = await api.inject({ method: "POST", url: `/deployments/${first}/promote`, headers: ADMIN });
    expect(back.json()).toMatchObject({ id: first, live: true });
    expect((await visit("site.test")).body).toContain("version 1");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("ne sert pas une version cassée et garde l'ancienne en ligne", async () => {
    const id = await push(await commit({ Dockerfile: "FROM node:22-alpine\nCMD [\"node\", \"-e\", \"console.error('boum'); process.exit(1)\"]" }));
    const d = await finished(id);
    expect(d.status).toBe("failed");
    expect(d.error).toContain("boum");
    expect((await visit("site.test")).body).toContain("version 1");
    expect(running(id)).toBe(false);
  });

  it("transmet les variables chiffrées et les masque dans le journal", async () => {
    const set = await api.inject({ method: "PUT", url: "/projects/site/env/MESSAGE", headers: ADMIN, payload: { value: "valeur-tres-secrete" } });
    expect(set.statusCode).toBe(204);
    const detail = await api.inject({ url: "/projects/site", headers: ADMIN });
    expect(detail.json().env).toEqual(["MESSAGE"]);
    expect(detail.body).not.toContain("valeur-tres-secrete");

    const id = await push(await commit({
      Dockerfile: "FROM node:22-alpine\nRUN echo valeur-tres-secrete dans le journal\n"
        + "COPY app.js /\nCMD [\"node\", \"/app.js\"]",
      "app.js": "require('http').createServer((q,r)=>r.end('env='+process.env.MESSAGE)).listen(process.env.PORT)",
    }));
    expect((await finished(id)).status).toBe("ready");
    expect((await visit("site.test")).body).toBe("env=valeur-tres-secrete");
    await until(async () => (await store.savedLog(id)) !== null);
    const log = await store.savedLog(id);
    expect(log).toContain("•••••• dans le journal");
    expect(log).not.toContain("valeur-tres-secrete");
  });

  it("n'accorde que des droits et une mémoire limités", async () => {
    const [d] = await store.deployments(projectId, 1);
    const host = JSON.parse(execFileSync("docker", ["inspect", "-f", "{{json .HostConfig}}", `skiff-${d!.id}`], { encoding: "utf8" }));
    expect(host).toMatchObject({ Memory: 128 * 1024 * 1024, PidsLimit: 256, CapDrop: ["ALL"], Privileged: false });
    expect(host.SecurityOpt).toContain("no-new-privileges");
  });

  it("garde deux versions et arrête les plus anciennes", async () => {
    // Prêtes : première, deuxième, celle avec MESSAGE. Limite : deux.
    expect((await store.deployment(first))?.status).toBe("stopped");
    expect(await until(() => !running(first))).toBe(true);
    expect((await store.deployment(second))?.status).toBe("ready");
    const refused = await api.inject({ method: "POST", url: `/deployments/${first}/promote`, headers: ADMIN });
    expect(refused.statusCode).toBe(409);
  });

  it("deux push rapprochés : seul le plus récent est publié", async () => {
    const slow = await push(await commit({ Dockerfile: "FROM node:22-alpine\nRUN sleep 20\nCMD [\"node\"]" }));
    await sleep(1500);
    const quick = await push(await commit({ Dockerfile: "FROM nginxinc/nginx-unprivileged:1.27-alpine\nCOPY index.html /usr/share/nginx/html/", "index.html": "rapide" }));
    expect((await finished(quick)).status).toBe("ready");
    expect((await finished(slow)).status).toBe("superseded");
    expect((await visit("site.test")).body).toBe("rapide");
  });

  it("crée un aperçu par pull request et le retire à la fermeture", async () => {
    const sha = await commit({ "index.html": "aperçu" });
    const id = (await pull("opened", sha)).json().deployment_id as string;
    expect((await finished(id)).status).toBe("ready");
    expect((await visit("site--pr-5.test")).body).toBe("aperçu");
    expect((await visit("site.test")).body).toBe("rapide"); // la production ne bouge pas
    const refused = await api.inject({ method: "POST", url: `/deployments/${id}/promote`, headers: ADMIN });
    expect(refused.statusCode).toBe(409);

    expect((await pull("closed", sha)).json()).toEqual({ closed: 5 });
    expect((await visit("site--pr-5.test")).status).toBe(404);
    expect(await until(() => !running(id))).toBe(true);
  });

  it("diffuse le journal et reprend après une coupure", async () => {
    const [d] = await store.deployments(projectId, 1);
    const all = await api.inject({ url: `/deployments/${d!.id}/logs`, headers: ADMIN });
    expect(all.headers["content-type"]).toBe("text/event-stream");
    const ids = [...all.body.matchAll(/^id: (.+)$/gm)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThan(5);
    expect(all.body).toContain("event: end");
    const rest = await api.inject({ url: `/deployments/${d!.id}/logs`, headers: { ...ADMIN, "last-event-id": ids.at(-3)! } });
    expect([...rest.body.matchAll(/^id: (.+)$/gm)].map((m) => m[1])).toEqual(ids.slice(-2));
  });

  it("refuse les demandes non autorisées ou dangereuses", async () => {
    expect((await hook("push", { ref: "refs/heads/main", after: "a".repeat(40) }, "faux")).statusCode).toBe(401);
    expect((await api.inject({ url: "/projects" })).statusCode).toBe(401);
    const create = (payload: object) => api.inject({ method: "POST", url: "/projects", headers: ADMIN,
      payload: { slug: "essai", repo_url: "https://github.com/a/b", ...payload } });
    for (const bad of [
      { repo_url: "http://github.com/a/b" }, { repo_url: "https://169.254.169.254/a" },
      { repo_url: "https://user:pass@github.com/a/b" }, { repo_url: "file:///etc" }, { slug: "A" }, { slug: "a--b" },
      { root_dir: "../x" }, { branch: "--upload-pack=x" },
    ]) expect((await create(bad)).statusCode, JSON.stringify(bad)).toBe(422);
    const ok = await create({});
    expect(ok.statusCode).toBe(201);
    expect(ok.json().webhook.secret).toHaveLength(64);
    expect((await create({})).statusCode).toBe(409);
  });

  it("supprimer un projet arrête ses applications", async () => {
    const live = (await store.deployments(projectId, 100)).filter((d) => d.status === "ready").map((d) => d.id);
    expect(live.length).toBeGreaterThan(0);
    expect((await api.inject({ method: "DELETE", url: "/projects/site", headers: ADMIN })).statusCode).toBe(204);
    expect(await until(() => !live.some(running))).toBe(true);
    expect((await visit("site.test")).status).toBe(404);
  });
});
