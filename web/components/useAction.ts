"use client";

import { useState } from "react";

/** Gère l'attente et l'erreur d'une action, pour que chaque bouton réagisse pareil. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur inattendue.");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, act };
}
