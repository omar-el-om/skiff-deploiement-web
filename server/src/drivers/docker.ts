import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Address } from "../db/store.js";
import { run } from "../exec.js";
import { containerName } from "../names.js";
import { APP_PORT, type Limits, type Runtime, type StartOptions } from "./runtime.js";
import { ProjectError } from "./source.js";

export async function buildImage(options: {
  folder: string; dockerfile: string; image: string; push: boolean; signal: AbortSignal;
  onLine: (line: string) => Promise<void>;
}): Promise<void> {
  const { folder, image, signal, onLine } = options;
  await run("docker", ["build", "--progress=plain", "--tag", image, "--label", "skiff=1",
    "--file", path.join(folder, options.dockerfile), folder],
    { signal, onLine, env: { ...process.env, DOCKER_BUILDKIT: "1" } });
  if (options.push) await run("docker", ["push", "--quiet", image], { signal, onLine });
}

export class DockerRuntime implements Runtime {
  /** `network` vide : le port est publié sur 127.0.0.1 (développement sans conteneur). */
  constructor(private readonly limits: Limits, private readonly network: string) {}

  async start({ deploymentId, image, env, signal }: StartOptions): Promise<Address> {
    const name = containerName(deploymentId);
    await this.stop(deploymentId); // reste d'un essai interrompu
    // Par fichier et non en argument : la liste des processus est visible de tous.
    const folder = await mkdtemp(path.join(tmpdir(), "skiff-env-"));
    try {
      const envFile = path.join(folder, "env");
      const all = { ...env, PORT: String(APP_PORT) };
      await writeFile(envFile, Object.entries(all).map(([k, v]) => `${k}=${v}\n`).join(""), { mode: 0o600 });
      await run("docker", [
        "run", "--detach", "--name", name, "--label", "skiff=1", "--env-file", envFile,
        "--memory", `${this.limits.memoryMb}m`, "--memory-swap", `${this.limits.memoryMb}m`,
        "--cpus", String(this.limits.cpus), "--pids-limit", "256",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        "--log-opt", "max-size=5m", "--log-opt", "max-file=2", "--restart", "on-failure:3",
        ...(this.network ? ["--network", this.network] : ["--publish", `127.0.0.1::${APP_PORT}`]),
        image,
      ], { signal });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
    if (this.network) return { host: name, port: APP_PORT };
    const mapping = await run("docker", ["port", name, `${APP_PORT}/tcp`], { signal }).catch(async (error: Error) => {
      // Un conteneur déjà arrêté n'a plus de port : la vraie cause est dans son journal.
      if (await this.alive(deploymentId)) throw error;
      throw new ProjectError(`L'application s'est arrêtée au démarrage.\n${await this.output(deploymentId)}`.trim());
    });
    return { host: "127.0.0.1", port: Number(mapping.split("\n")[0]?.split(":").at(-1)) };
  }

  async alive(deploymentId: string): Promise<boolean> {
    const state = await run("docker",
      ["inspect", "--format", "{{.State.Status}} {{.RestartCount}}", containerName(deploymentId)]).catch(() => "");
    return state === "running 0" || state === "created 0";
  }

  async output(deploymentId: string): Promise<string> {
    const lines: string[] = [];
    await run("docker", ["logs", "--tail", "50", containerName(deploymentId)],
      { onLine: (line) => void lines.push(line) }).catch(() => undefined);
    return lines.join("\n");
  }

  async stop(deploymentId: string): Promise<void> {
    await run("docker", ["rm", "--force", "--volumes", containerName(deploymentId)]).catch((error: Error) => {
      if (!/no such container/i.test(error.message)) throw error;
    });
  }
}
