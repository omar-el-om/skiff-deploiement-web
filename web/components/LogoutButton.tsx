"use client";

import { usePathname } from "next/navigation";

import { send } from "@/lib/client";

export function LogoutButton() {
  if (usePathname() === "/login") return null;
  return (
    <button onClick={() => void send("DELETE", "/session").finally(() => window.location.assign("/login"))}>
      Se déconnecter
    </button>
  );
}
