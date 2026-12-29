import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type Server } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";

import { loadConfig } from "./config.js";
import { Store, type Address } from "./db/store.js";

type Resolve = (hostname: string) => Promise<Address | null>;

// Ces en-têtes concernent une seule connexion : ils ne se transmettent pas.
const HOP_BY_HOP = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer",
  "transfer-encoding", "upgrade"];

const hostname = (req: IncomingMessage) => (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();

/** Garde les adresses une seconde : la base n'est pas interrogée à chaque image. */
export function cached(resolve: Resolve, ttlMs = 1000, max = 10_000): Resolve {
  const entries = new Map<string, { at: number; value: Promise<Address | null> }>();
  return (name) => {
    const hit = entries.get(name);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    // Des noms inventés ne doivent pas remplir la mémoire.
    if (entries.size >= max) entries.clear();
    const value = resolve(name);
    entries.set(name, { at: Date.now(), value });
    value.catch(() => entries.delete(name));
    return value;
  };
}

function forwardHeaders(req: IncomingMessage): IncomingHttpHeaders {
  const headers = { ...req.headers };
  const listed = (headers.connection ?? "").split(",").map((h) => h.trim().toLowerCase());
  for (const name of [...HOP_BY_HOP, ...listed]) delete headers[name];
  // Remplacé et non complété : un visiteur ne peut pas inventer son adresse.
  headers["x-forwarded-for"] = req.socket.remoteAddress ?? "";
  headers["x-forwarded-host"] = req.headers.host;
  return headers;
}

const page = (title: string, text: string) =>
  `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title><body style="font:1.1rem/1.5 system-ui;max-width:32rem;margin:20vh auto;padding:0 1rem">
<h1>${title}</h1><p>${text}</p></body></html>`;

export function createProxy(resolve: Resolve, scheme: "http" | "https" = "http"): Server {
  const server = createServer(async (req, res) => {
    const fail = (status: number, title: string, text: string) => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(page(title, text));
    };
    let target: Address | null;
    try {
      target = await resolve(hostname(req));
    } catch (error) {
      console.error("résolution impossible :", (error as Error).message);
      return fail(503, "Service indisponible", "Réessaie dans un instant.");
    }
    if (!target) return fail(404, "Rien ici", "Aucune application n'est publiée à cette adresse.");

    const headers = forwardHeaders(req);
    headers["x-forwarded-proto"] = scheme;
    const upstream = request({ ...target, method: req.method, path: req.url, headers, timeout: 60_000 }, (answer) => {
      const back = { ...answer.headers };
      for (const name of HOP_BY_HOP) delete back[name];
      res.writeHead(answer.statusCode ?? 502, back);
      answer.pipe(res);
      answer.on("error", () => res.destroy());
    });
    upstream.on("timeout", () => upstream.destroy(new Error("délai dépassé")));
    upstream.on("error", () => fail(502, "Application injoignable", "Elle a peut-être rencontré une erreur."));
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });

  // WebSocket : une fois la demande transmise, les octets passent tels quels.
  server.on("upgrade", async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const target = await resolve(hostname(req)).catch(() => null);
    if (!target) return void socket.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n");
    const upstream = connect(target.port, target.host, () => {
      const headers = { ...forwardHeaders(req), connection: "Upgrade", upgrade: req.headers.upgrade, "x-forwarded-proto": scheme };
      const lines = Object.entries(headers).flatMap(([name, value]) =>
        value === undefined ? [] : [value].flat().map((v) => `${name}: ${v}`));
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
    upstream.on("close", () => socket.destroy());
  });
  return server;
}

if (import.meta.main) {
  const config = loadConfig();
  const store = Store.connect(config.DATABASE_URL);
  const server = createProxy(cached((name) => store.resolve(name)), config.PUBLIC_APPS_SCHEME);
  server.listen(config.PROXY_PORT, () => console.log(`proxy prêt sur le port ${config.PROXY_PORT}`));
  const stop = () => {
    server.close(() => void store.pool.end());
    server.closeIdleConnections();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
