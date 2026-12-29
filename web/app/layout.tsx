import "./globals.css";

import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { LogoutButton } from "@/components/LogoutButton";

export const metadata: Metadata = {
  title: { default: "Skiff", template: "%s, Skiff" },
  description: "Met une application en ligne à chaque push.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body>
        <header className="top">
          <div>
            <Link href="/" className="brand">Skiff</Link>
            <LogoutButton />
          </div>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
