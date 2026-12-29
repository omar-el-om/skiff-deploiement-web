import type { Address } from "../db/store.js";

/** Port sur lequel chaque application doit écouter (variable PORT). */
export const APP_PORT = 8080;

export interface StartOptions {
  deploymentId: string;
  image: string;
  env: Record<string, string>;
  signal: AbortSignal;
}

/** Exécute les applications. Deux versions : Docker sur une machine, Kubernetes sur un cluster. */
export interface Runtime {
  start(options: StartOptions): Promise<Address>;
  /** false si l'application s'est arrêtée toute seule. */
  alive(deploymentId: string): Promise<boolean>;
  output(deploymentId: string): Promise<string>;
  /** Sans effet si l'application n'existe plus. */
  stop(deploymentId: string): Promise<void>;
}

export interface Limits {
  memoryMb: number;
  cpus: number;
}
