import type { Status } from "@/lib/types";

const TEXT: Record<Status, string> = {
  queued: "En attente", building: "Construction", starting: "Démarrage", ready: "Prêt",
  failed: "Échec", superseded: "Remplacé", stopped: "Arrêté",
};

export function StatusLabel({ status }: { status: Status }) {
  const tone = status === "ready" || status === "failed" ? status : ["superseded", "stopped"].includes(status) ? "muted" : "busy";
  return <span className={`status ${tone}`}>{TEXT[status]}</span>;
}
