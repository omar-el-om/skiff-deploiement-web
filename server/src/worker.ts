import { Worker } from "bullmq";
import { Redis } from "ioredis";

import { loadConfig, type Config } from "./config.js";
import { Vault } from "./crypto.js";
import { Store } from "./db/store.js";
import { DockerRuntime } from "./drivers/docker.js";
import { inClusterApi, KubernetesRuntime } from "./drivers/kubernetes.js";
import type { Runtime } from "./drivers/runtime.js";
import { run } from "./exec.js";
import { LogStream } from "./logs.js";
import { deploy, stopAll, type Context } from "./pipeline.js";
import { QUEUE_NAME, redisOptions, type JobData } from "./queue.js";

function createRuntime(config: Config): Runtime {
  const limits = { memoryMb: config.APP_MEMORY_MB, cpus: config.APP_CPUS };
  return config.RUNTIME === "kubernetes"
    ? new KubernetesRuntime(inClusterApi(), config.K8S_NAMESPACE, limits)
    : new DockerRuntime(limits, config.DOCKER_NETWORK);
}

export function startWorker(ctx: Context, name = QUEUE_NAME): Worker<JobData> {
  const worker = new Worker<JobData>(name, async ({ data }) => {
    if (data.type === "stop") return stopAll(ctx, data.deploymentIds);
    await deploy(ctx, data.deploymentId);
  }, {
    connection: redisOptions(ctx.config.REDIS_URL),
    concurrency: ctx.config.BUILD_CONCURRENCY,
  });
  worker.on("failed", (job, error) => console.error("tâche en échec", job?.id, error));
  worker.on("error", (error) => console.error("worker :", error.message));
  return worker;
}

if (import.meta.main) {
  const config = loadConfig();
  const store = Store.connect(config.DATABASE_URL);
  await store.migrate();
  const redis = new Redis(redisOptions(config.REDIS_URL));
  const worker = startWorker({
    config, store, vault: new Vault(config.ENCRYPTION_KEY), logs: new LogStream(redis), runtime: createRuntime(config),
  });
  // Images sans conteneur depuis plus d'un jour : le disque ne se remplit pas.
  const cleaning = setInterval(() => {
    run("docker", ["image", "prune", "--all", "--force", "--filter", "label=skiff=1", "--filter", "until=24h"])
      .catch((error: Error) => console.error("nettoyage :", error.message));
  }, 3600_000);
  console.log(`worker prêt (${config.RUNTIME}, ${config.BUILD_CONCURRENCY} builds en parallèle)`);

  const stop = async () => {
    clearInterval(cleaning);
    await worker.close(); // termine les déploiements en cours
    redis.disconnect();
    await store.pool.end();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
