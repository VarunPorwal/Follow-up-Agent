import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-serif/400.css";
import "@fontsource/ibm-plex-mono/400.css";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Follow-Up Agent", description: "Chases overdue invoices by email and hands over only the cases that need a decision.", robots: { index: false } };
export const viewport: Viewport = { themeColor: "#ffffff" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en-IN"><body><Shell>{children}</Shell></body></html>;
}
