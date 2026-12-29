import Link from "next/link";

export default function NotFound() {
  return (
    <div className="stack">
      <h1>Page introuvable</h1>
      <p>Ce projet ou ce déploiement n&apos;existe pas. <Link href="/">Revenir aux projets</Link></p>
    </div>
  );
}
