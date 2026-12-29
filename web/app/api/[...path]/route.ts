import type { NextRequest } from "next/server";

import { API_URL, COOKIE } from "@/lib/server";

type Context = { params: Promise<{ path: string[] }> };

const json = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Une application publiée sur un sous-domaine compte comme « même site » : le
 * cookie SameSite ne suffit donc pas. On exige que la demande vienne du
 * tableau de bord lui-même.
 */
function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  return origin !== null && URL.canParse(origin) && new URL(origin).host === req.headers.get("host");
}

async function relay(req: NextRequest, { params }: Context): Promise<Response> {
  if (req.method !== "GET" && !sameOrigin(req)) return json(403, "Origine refusée.");
  const { path } = await params;
  if (path.join("/") === "session") return session(req);

  const token = req.cookies.get(COOKIE)?.value;
  if (!token) return json(401, "Non connecté.");
  const headers = new Headers({ authorization: `Bearer ${token}` });
  for (const name of ["content-type", "last-event-id"]) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  const body = req.method === "GET" ? undefined : await req.text();
  const target = `${API_URL}/${path.map(encodeURIComponent).join("/")}`;
  let answer: Response;
  try {
    // Le signal arrête aussi le suivi du journal quand l'onglet se ferme.
    answer = await fetch(target, { method: req.method, headers, body: body || undefined, signal: req.signal, cache: "no-store" });
  } catch {
    return json(502, "L'API ne répond pas.");
  }
  return new Response(answer.status === 204 ? null : answer.body, {
    status: answer.status,
    headers: { "content-type": answer.headers.get("content-type") ?? "application/json", "cache-control": "no-store, no-transform" },
  });
}

async function session(req: NextRequest): Promise<Response> {
  const secure = process.env.COOKIE_SECURE === "true" ? "; Secure" : "";
  const cookie = (value: string, age: number) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`;
  if (req.method === "DELETE") {
    return new Response(null, { status: 204, headers: { "set-cookie": cookie("", 0) } });
  }
  if (req.method !== "POST") return json(405, "Méthode refusée.");
  const { token } = (await req.json().catch(() => ({}))) as { token?: unknown };
  if (typeof token !== "string" || !/^[\w.~+/=-]{1,200}$/.test(token)) return json(401, "Jeton incorrect.");
  const check = await fetch(`${API_URL}/projects`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" })
    .catch(() => null);
  if (!check) return json(502, "L'API ne répond pas.");
  if (!check.ok) return json(401, "Jeton incorrect.");
  return new Response(null, { status: 204, headers: { "set-cookie": cookie(token, 7 * 24 * 3600) } });
}

export { relay as DELETE, relay as GET, relay as POST, relay as PUT };
