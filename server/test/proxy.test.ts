import { createServer, get, type IncomingMessage, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";

import { afterAll, beforeAll, expect, it } from "vitest";

import { cached, createProxy } from "../src/proxy.js";

let app: Server;
let proxy: Server;
let seen: IncomingMessage["headers"] = {};
const port = (s: Server) => (s.address() as AddressInfo).port;
const listen = (s: Server) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r));

beforeAll(async () => {
  app = createServer((req, res) => {
    seen = req.headers;
    if (req.method === "POST") return void req.pipe(res);
    res.setHeader("set-cookie", ["a=1", "b=2"]);
    res.end(`chemin ${req.url}`);
  });
  app.on("upgrade", (_req, socket) => {
    socket.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: echo\r\nconnection: Upgrade\r\n\r\n");
    socket.pipe(socket);
  });
  await listen(app);
  proxy = createProxy(async (name) => {
    if (name === "site.test") return { host: "127.0.0.1", port: port(app) };
    if (name === "mort.test") return { host: "127.0.0.1", port: 1 };
    if (name === "panne.test") throw new Error("base arrêtée");
    return null;
  });
  await listen(proxy);
});
afterAll(() => {
  app.closeAllConnections();
  proxy.closeAllConnections();
  app.close();
  proxy.close();
});

const call = (host: string, headers = {}) =>
  new Promise<{ status: number; body: string; headers: IncomingMessage["headers"] }>((resolve, reject) => {
    get({ port: port(proxy), path: "/a?b=1", headers: { host, ...headers }, agent: false }, async (res) => {
      let body = "";
      for await (const chunk of res) body += chunk;
      resolve({ status: res.statusCode!, body, headers: res.headers });
    }).on("error", reject);
  });

it("transmet selon le nom de domaine, sans tenir compte du port ni des majuscules", async () => {
  const answer = await call("Site.TEST:8080");
  expect(answer).toMatchObject({ status: 200, body: "chemin /a?b=1" });
  expect(answer.headers["set-cookie"]).toEqual(["a=1", "b=2"]);
});

it("remplace une fausse adresse et retire les en-têtes de connexion", async () => {
  await call("site.test", { "x-forwarded-for": "1.2.3.4", "x-perso": "secret", connection: "close, x-perso" });
  expect(seen["x-forwarded-for"]).toContain("127.0.0.1");
  expect(seen["x-forwarded-for"]).not.toContain("1.2.3.4");
  expect(seen["x-perso"]).toBeUndefined();
});

it("répond clairement quand l'application manque ou ne répond pas", async () => {
  expect((await call("inconnu.test")).status).toBe(404);
  expect((await call("mort.test")).status).toBe(502);
  expect((await call("panne.test")).status).toBe(503);
});

it("transmet le corps d'une demande", async () => {
  const response = await new Promise<string>((resolve, reject) => {
    const socket = connect(port(proxy), "127.0.0.1", () =>
      socket.write("POST / HTTP/1.1\r\nhost: site.test\r\nconnection: close\r\ncontent-length: 5\r\n\r\nsalut"));
    let data = "";
    socket.on("data", (c) => (data += c)).on("end", () => resolve(data)).on("error", reject);
  });
  expect(response).toContain("salut");
});

it("laisse passer les WebSockets", async () => {
  const data = await new Promise<string>((resolve, reject) => {
    const socket = connect(port(proxy), "127.0.0.1", () =>
      socket.write("GET / HTTP/1.1\r\nhost: site.test\r\nconnection: Upgrade\r\nupgrade: echo\r\n\r\n"));
    let received = "";
    socket.on("data", (chunk) => {
      const first = received === "";
      received += chunk;
      if (first) socket.write("ping");
      else socket.destroy();
    }).on("close", () => resolve(received)).on("error", reject);
  });
  expect(data).toMatch(/101 Switching[\s\S]*ping$/);
});

it("garde une adresse en mémoire sans dépasser la limite", async () => {
  let calls = 0;
  const resolve = cached(async () => ({ host: "h", port: ++calls }), 50, 2);
  await resolve("a");
  expect((await resolve("a"))?.port).toBe(1);
  await new Promise((r) => setTimeout(r, 60));
  expect((await resolve("a"))?.port).toBe(2);
});
