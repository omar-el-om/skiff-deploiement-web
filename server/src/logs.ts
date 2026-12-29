import type { Redis } from "ioredis";

export interface LogLine {
  id: string;
  text: string;
}

const key = (deploymentId: string) => `skiff:log:${deploymentId}`;
const MAX_LINES = 5000;
const TTL_S = 24 * 3600;

/** Lignes en direct, dans un flux Redis. Chaque ligne a un numéro : on reprend où on s'est arrêté. */
export class LogStream {
  constructor(private readonly redis: Redis) {}

  writer(deploymentId: string, secrets: string[]): (text: string) => Promise<void> {
    // Du plus long au plus court : un secret contenu dans un autre reste masqué.
    const hidden = secrets.filter((s) => s.length >= 6).sort((a, b) => b.length - a.length);
    return async (text) => {
      let safe = stripAnsi(text).slice(0, 4000);
      for (const secret of hidden) safe = safe.replaceAll(secret, "••••••");
      await this.redis
        .multi()
        .xadd(key(deploymentId), "MAXLEN", "~", MAX_LINES, "*", "text", safe)
        .expire(key(deploymentId), TTL_S)
        .exec();
    };
  }

  async read(deploymentId: string, after: string | null): Promise<LogLine[]> {
    const start = after === null ? "-" : `(${after}`;
    const rows = await this.redis.xrange(key(deploymentId), start, "+", "COUNT", 500);
    return rows.map(([id, fields]) => ({ id, text: fields[1] ?? "" }));
  }

  async all(deploymentId: string): Promise<string> {
    const rows = await this.redis.xrange(key(deploymentId), "-", "+");
    return rows.map(([, fields]) => fields[1] ?? "").join("\n");
  }
}

// eslint-disable-next-line no-control-regex
export const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replaceAll("\r", "");
