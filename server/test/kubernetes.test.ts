import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { KubernetesRuntime, manifests } from "../src/drivers/kubernetes.js";

const ID = "11111111-2222-3333-4444-555555555555";
const calls: { method: string; url: string; auth?: string; type?: string; body: string }[] = [];
let pods: unknown[] = [];
let missing = false;
let server: Server;
let runtime: KubernetesRuntime;
const limits = { memoryMb: 256, cpus: 0.5 };

// Fausse API Kubernetes : vérifie ce qui est réellement envoyé.
beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, type: req.headers["content-type"], body });
    if (missing) return void res.writeHead(404).end("{}");
    if (req.url!.includes("/log?")) return void res.end("journal");
    res.end(req.url!.includes("/pods?") ? JSON.stringify({ items: pods }) : "{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  runtime = new KubernetesRuntime(
    { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: async () => "jeton" }, "apps", limits);
});
afterAll(() => server.close());
beforeEach(() => {
  calls.length = 0;
  missing = false;
});

it("crée le secret, le déploiement puis le service", async () => {
  const address = await runtime.start({ deploymentId: ID, image: "r/x:1", env: { A: "b" }, signal: AbortSignal.timeout(5000) });
  expect(address).toEqual({ host: `skiff-${ID}.apps.svc`, port: 8080 });
  expect(calls.map((c) => c.url.split("?")[0])).toEqual([
    `/api/v1/namespaces/apps/secrets/skiff-${ID}`,
    `/apis/apps/v1/namespaces/apps/deployments/skiff-${ID}`,
    `/api/v1/namespaces/apps/services/skiff-${ID}`,
  ]);
  expect(calls[0]).toMatchObject({ method: "PATCH", auth: "Bearer jeton", type: "application/apply-patch+yaml" });
});

it("limite les ressources et les droits de l'application", () => {
  const spec = JSON.stringify(manifests(ID, "r/x:1", {}, limits)[1]);
  expect(spec).toContain('"automountServiceAccountToken":false');
  expect(spec).toContain('"limits":{"cpu":"0.5","memory":"256Mi"}');
  expect(spec).toContain('"drop":["ALL"]');
});

it("détecte une application qui redémarre ou une image absente", async () => {
  const pod = (container: object) => ({ metadata: { name: "p" }, status: { containerStatuses: [container] } });
  pods = [pod({ restartCount: 0, state: { waiting: { reason: "ContainerCreating" } } })];
  expect(await runtime.alive(ID)).toBe(true);
  pods = [pod({ restartCount: 0, state: { waiting: { reason: "ImagePullBackOff" } } })];
  expect(await runtime.alive(ID)).toBe(false);
  pods = [pod({ restartCount: 2 })];
  expect(await runtime.alive(ID)).toBe(false);
  expect(await runtime.output(ID)).toBe("journal");
  expect(calls.at(-1)?.url).toContain("previous=true");
});

it("arrêter une application déjà supprimée ne pose pas de problème", async () => {
  missing = true;
  await runtime.stop(ID);
  expect(calls.map((c) => c.method)).toEqual(["DELETE", "DELETE", "DELETE"]);
});

it("la plateforme refuse les variables ajoutées par Kubernetes (API_PORT=tcp://...)", () => {
  const files = readFileSync(new URL("../../k8s/platform.yaml", import.meta.url), "utf8").split("\n---\n");
  const deployments = files.filter((f) => f.includes("kind: Deployment"));
  expect(deployments).toHaveLength(4);
  for (const deployment of deployments) expect(deployment).toMatch(/^ {6}enableServiceLinks: false$/m);
});
