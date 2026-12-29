import { Queue } from "bullmq";

export const QUEUE_NAME = "skiff";

export type JobData = { type: "deploy"; deploymentId: string } | { type: "stop"; deploymentIds: string[] };

export function redisOptions(url: string) {
  const u = new URL(url);
  return {
    host: u.hostname, port: Number(u.port || 6379), db: Number(u.pathname.slice(1) || 0),
    ...(u.username && { username: decodeURIComponent(u.username) }),
    ...(u.password && { password: decodeURIComponent(u.password) }),
    ...(u.protocol === "rediss:" && { tls: {} }),
    maxRetriesPerRequest: null, // exigé par BullMQ
  };
}

export class Jobs {
  readonly queue: Queue<JobData>;

  constructor(redisUrl: string, name = QUEUE_NAME) {
    this.queue = new Queue<JobData>(name, {
      connection: redisOptions(redisUrl),
      defaultJobOptions: { removeOnComplete: 200, removeOnFail: 200 },
    });
  }

  async deploy(deploymentId: string): Promise<void> {
    // Même identifiant : une demande répétée ne crée pas deux tâches.
    await this.queue.add("deploy", { type: "deploy", deploymentId }, { jobId: deploymentId });
  }

  async stop(deploymentIds: string[]): Promise<void> {
    if (deploymentIds.length === 0) return;
    await this.queue.add("stop", { type: "stop", deploymentIds },
      { attempts: 5, backoff: { type: "exponential", delay: 2000 } });
  }

  close = () => this.queue.close();
}
