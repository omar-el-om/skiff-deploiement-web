import "server-only";

import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

export const COOKIE = "skiff_token";
export const API_URL = process.env.SKIFF_API_URL ?? "http://localhost:4000";

/** Lecture depuis une page serveur. Le jeton ne quitte jamais le serveur. */
export async function read<T>(path: string): Promise<T> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) redirect("/login");
  const response = await fetch(API_URL + path, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  if (response.status === 401) redirect("/login");
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error(`L'API a répondu ${response.status}.`);
  return (await response.json()) as T;
}
