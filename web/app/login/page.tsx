"use client";

import { useState } from "react";

import { useAction } from "@/components/useAction";
import { send } from "@/lib/client";

export default function Login() {
  const [token, setToken] = useState("");
  const { busy, error, act } = useAction();
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      void act(async () => {
        await send("POST", "/session", { token: token.trim() });
        window.location.assign("/");
      });
    }}>
      <h1>Connexion</h1>
      <label>
        Jeton d&apos;administration
        <small>La valeur ADMIN_TOKEN de ton fichier .env</small>
        <input type="password" autoComplete="current-password" required value={token} onChange={(e) => setToken(e.target.value)} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div><button className="primary" disabled={busy}>Se connecter</button></div>
    </form>
  );
}
