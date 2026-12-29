"use client";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <div className="stack">
      <h1>L&apos;API ne répond pas</h1>
      <p>Vérifie que le service « api » est lancé, puis réessaie.</p>
      <div><button onClick={reset}>Réessayer</button></div>
    </div>
  );
}
