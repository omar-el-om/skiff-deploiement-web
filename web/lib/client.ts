/** Appel depuis le navigateur, à travers le relais /api qui ajoute le jeton. */
export async function send<T = void>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401 && path !== "/session") {
    window.location.assign("/login");
    throw new Error("Session expirée.");
  }
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? "La demande a échoué.");
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}
