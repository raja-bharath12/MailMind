import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MailMind — Smart Deadlines & Work Done",
  description: "Turn mail and messages into prioritized deadlines with morning 6:30 AM checks, follow-ups, and Work Done charts.",
  manifest: "/manifest.json"
};

export const viewport: Viewport = {
  themeColor: "#3B5BDB",
  width: "device-width",
  initialScale: 1
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
