import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MailMind — Smart Deadlines & Work Done",
  description: "Turn mail and messages into prioritized deadlines with morning 6:30 AM checks, follow-ups, and Work Done charts.",
  manifest: "/manifest.json?v=3",
  icons: {
    icon: [
      { url: "/icon-192.png?v=3", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png?v=3", sizes: "512x512", type: "image/png" },
      { url: "/icon.svg?v=3", type: "image/svg+xml" }
    ],
    shortcut: "/icon-192.png?v=3",
    apple: "/icon-192.png?v=3"
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "MailMind"
  }
};

export const viewport: Viewport = {
  themeColor: "#FFFFFF",
  colorScheme: "light",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover"
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
