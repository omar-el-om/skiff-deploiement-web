import { readFile } from "node:fs/promises";

import type { Address } from "../db/store.js";
import { containerName } from "../names.js";
import { APP_PORT, type Limits, type Runtime, type StartOptions } from "./runtime.js";

interface Api {
  url: string;
  token: () => Promise<string>;
}

const ACCOUNT = "/var/run/secrets/kubernetes.io/serviceaccount";

/** Accès au cluster depuis un pod. NODE_EXTRA_CA_CERTS doit désigner le certificat du cluster. */
export const inClusterApi = (): Api => ({
  url: `https://${process.env.KUBERNETES_SERVICE_HOST}:${process.env.KUBERNETES_SERVICE_PORT}`,
  // Relu à chaque appel : Kubernetes le renouvelle régulièrement.
  token: async () => (await readFile(`${ACCOUNT}/token`, "utf8")).trim(),
});

type Manifest = { apiVersion: string; kind: string; metadata: { name: string; [k: string]: unknown }; [k: string]: unknown };

export function manifests(id: string, image: string, env: Record<string, string>, limits: Limits): Manifest[] {
  const name = containerName(id);
  const labels = { app: name, "app.kubernetes.io/managed-by": "skiff" };
  return [
    { apiVersion: "v1", kind: "Secret", metadata: { name, labels }, type: "Opaque", stringData: env },
    {
      apiVersion: "apps/v1", kind: "Deployment", metadata: { name, labels },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: name } },
        template: {
          metadata: { labels },
          spec: {
            // Le code publié ne doit pas pouvoir parler à l'API du cluster.
            automountServiceAccountToken: false,
            enableServiceLinks: false,
            containers: [{
              name: "app", image,
              envFrom: [{ secretRef: { name } }],
              env: [{ name: "PORT", value: String(APP_PORT) }],
              ports: [{ containerPort: APP_PORT }],
              readinessProbe: { tcpSocket: { port: APP_PORT }, periodSeconds: 2 },
              resources: {
                requests: { cpu: "50m", memory: `${Math.ceil(limits.memoryMb / 4)}Mi` },
                limits: { cpu: String(limits.cpus), memory: `${limits.memoryMb}Mi` },
              },
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ["ALL"] },
                seccompProfile: { type: "RuntimeDefault" },
              },
            }],
          },
        },
      },
    },
    {
      apiVersion: "v1", kind: "Service", metadata: { name, labels },
      spec: { selector: { app: name }, ports: [{ port: APP_PORT }] },
    },
  ];
}

const PATHS: Record<string, string> = {
  Secret: "/api/v1/namespaces/{ns}/secrets",
  Service: "/api/v1/namespaces/{ns}/services",
  Deployment: "/apis/apps/v1/namespaces/{ns}/deployments",
};

export class KubernetesRuntime implements Runtime {
  constructor(private readonly api: Api, private readonly namespace: string, private readonly limits: Limits) {}

  async start({ deploymentId, image, env, signal }: StartOptions): Promise<Address> {
    for (const manifest of manifests(deploymentId, image, env, this.limits)) {
      // « Server-side apply » : crée ou met à jour, donc rejouable sans risque.
      await this.request("PATCH", `${this.path(manifest.kind)}/${manifest.metadata.name}?fieldManager=skiff&force=true`,
        JSON.stringify(manifest), "application/apply-patch+yaml", signal);
    }
    return { host: `${containerName(deploymentId)}.${this.namespace}.svc`, port: APP_PORT };
  }

  async alive(deploymentId: string): Promise<boolean> {
    const pods = await this.pods(deploymentId);
    return pods.every((pod) => (pod.status?.containerStatuses ?? []).every((c) =>
      c.restartCount === 0 && !["ErrImagePull", "ImagePullBackOff", "InvalidImageName"].includes(c.state?.waiting?.reason ?? "")));
  }

  async output(deploymentId: string): Promise<string> {
    const [pod] = await this.pods(deploymentId);
    if (!pod) return "";
    const base = `/api/v1/namespaces/${this.namespace}/pods/${pod.metadata.name}/log?tailLines=50`;
    const restarted = (pod.status?.containerStatuses?.[0]?.restartCount ?? 0) > 0;
    return this.request("GET", restarted ? `${base}&previous=true` : base).catch(() => "");
  }

  async stop(deploymentId: string): Promise<void> {
    const name = containerName(deploymentId);
    for (const kind of ["Service", "Deployment", "Secret"]) {
      // Background : supprime aussi les pods.
      await this.request("DELETE", `${this.path(kind)}/${name}?propagationPolicy=Background`);
    }
  }

  private path(kind: string): string {
    return PATHS[kind]!.replace("{ns}", this.namespace);
  }

  private async pods(id: string): Promise<Pod[]> {
    const selector = encodeURIComponent(`app=${containerName(id)}`);
    const body = await this.request("GET", `/api/v1/namespaces/${this.namespace}/pods?labelSelector=${selector}`);
    return (JSON.parse(body) as { items: Pod[] }).items;
  }

  private async request(method: string, path: string, body?: string, type?: string, signal?: AbortSignal): Promise<string> {
    const timeout = AbortSignal.timeout(15_000);
    const response = await fetch(this.api.url + path, {
      method, body,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { authorization: `Bearer ${await this.api.token()}`, ...(type && { "content-type": type }) },
    });
    const text = await response.text();
    if (!response.ok && !(method === "DELETE" && response.status === 404)) {
      throw new Error(`Kubernetes ${method} ${path.split("?")[0]} : ${response.status} ${text.slice(0, 300)}`);
    }
    return text;
  }
}

interface Pod {
  metadata: { name: string };
  status?: { containerStatuses?: { restartCount: number; state?: { waiting?: { reason?: string } } }[] };
}
