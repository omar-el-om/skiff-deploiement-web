import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

interface Options {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  onLine?: (line: string) => Promise<void> | void;
}

export class CommandError extends Error {}

/**
 * Lance un programme sans shell : un argument ne peut pas devenir une commande.
 * Renvoie la sortie standard. `onLine` reçoit les deux sorties au fil de l'eau.
 */
export async function run(command: string, args: string[], options: Options = {}): Promise<string> {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    signal: options.signal,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out: string[] = [];
  const tail: string[] = [];
  const read = async (stream: NodeJS.ReadableStream, sink?: string[]) => {
    for await (const line of createInterface({ input: stream })) {
      sink?.push(line);
      tail.push(line);
      if (tail.length > 5) tail.shift();
      await options.onLine?.(line);
    }
  };
  const exit = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  const [code] = await Promise.all([exit, read(child.stdout, out), read(child.stderr)]);
  if (code !== 0) {
    throw new CommandError(`${command} ${args[0] ?? ""} a échoué (code ${code}) : ${tail.join(" / ").slice(0, 500)}`);
  }
  return out.join("\n");
}
