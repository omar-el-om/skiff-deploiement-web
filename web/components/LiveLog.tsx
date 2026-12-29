"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

export function LiveLog({ id }: { id: string }) {
  const router = useRouter();
  const [lines, setLines] = useState<string[]>([]);
  const [state, setState] = useState<"live" | "reconnecting" | "done">("live");
  const box = useRef<HTMLPreElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    setLines([]);
    // En cas de coupure, le navigateur se reconnecte et envoie Last-Event-ID.
    const source = new EventSource(`/api/deployments/${id}/logs`);
    source.onopen = () => setState("live");
    source.onerror = () => setState("reconnecting");
    source.addEventListener("line", (e) => setLines((all) => [...all, JSON.parse((e as MessageEvent<string>).data) as string]));
    source.addEventListener("end", () => {
      source.close();
      setState("done");
      router.refresh();
    });
    return () => source.close();
  }, [id, router]);

  // Suit la fin du journal, sauf si la personne est remontée pour lire.
  useEffect(() => {
    if (follow.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);

  return (
    <section className="stack">
      <div className="head">
        <h2>Journal</h2>
        <p className="muted" role="status">
          {state === "live" ? "En direct" : state === "reconnecting" ? "Reconnexion…" : `${lines.length} lignes`}
        </p>
      </div>
      <pre className="log" ref={box} tabIndex={0} aria-label="Journal du déploiement" onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}>
        {lines.length ? lines.join("\n") : "En attente des premières lignes…"}
      </pre>
    </section>
  );
}
