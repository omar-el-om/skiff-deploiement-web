import { z } from "zod";

const list = (fallback: string) =>
  z.string().default(fallback).transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean));

const schema = z
  .object({
    DATABASE_URL: z.url(),
    REDIS_URL: z.url().default("redis://localhost:6379"),
    ADMIN_TOKEN: z.string().min(24),
    ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/, "64 caractères hexadécimaux (openssl rand -hex 32)"),
    API_PORT: z.coerce.number().default(4000),
    PROXY_PORT: z.coerce.number().default(8080),
    /** Les applications sont publiées sur <projet>.BASE_DOMAIN. */
    BASE_DOMAIN: z.string().default("localhost"),
    PUBLIC_API_URL: z.url().default("http://localhost:4000"),
    PUBLIC_APPS_SCHEME: z.enum(["http", "https"]).default("http"),
    PUBLIC_APPS_PORT: z.string().default("8080"),
    /** Hébergeurs autorisés : le serveur ne doit pas cloner n'importe quelle adresse. */
    GIT_HOSTS: list("github.com,gitlab.com"),
    RUNTIME: z.enum(["docker", "kubernetes"]).default("docker"),
    /** Registre d'images. Obligatoire avec Kubernetes, inutile en local. */
    REGISTRY: z.string().optional(),
    /** Réseau Docker partagé avec le proxy. Vide : port publié sur 127.0.0.1. */
    DOCKER_NETWORK: z.string().default(""),
    K8S_NAMESPACE: z.string().default("skiff-apps"),
    BUILD_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
    BUILD_TIMEOUT_S: z.coerce.number().int().default(900),
    START_TIMEOUT_S: z.coerce.number().int().default(60),
    APP_MEMORY_MB: z.coerce.number().int().default(256),
    APP_CPUS: z.coerce.number().default(0.5),
    KEEP_RELEASES: z.coerce.number().int().min(1).default(5),
  })
  .refine((c) => c.RUNTIME !== "kubernetes" || c.REGISTRY, {
    message: "REGISTRY est obligatoire avec RUNTIME=kubernetes",
  });

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // Une variable vide compte comme absente, pour laisser jouer la valeur par défaut.
  const present = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ""));
  const result = schema.safeParse(present);
  if (!result.success) {
    throw new Error(`Configuration incorrecte :\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
