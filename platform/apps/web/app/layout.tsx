import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  // Placeholder branding: the store name and logo are open questions for the client.
  title: { default: "[Store name] — Pet food, supplies & care", template: "%s · [Store name]" },
  description: "Pet food, supplies and care products, delivered locally.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body className="min-h-screen bg-stone-50 text-stone-900 antialiased">{children}</body>
    </html>
  );
}
