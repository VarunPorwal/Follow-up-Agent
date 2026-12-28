import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import { THEME_SCRIPT } from "@/lib/theme-script";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Follow-Up Agent", description: "Chases overdue invoices by email and hands over only the cases that need a decision.", robots: { index: false } };
export const viewport: Viewport = { themeColor: "#f6f6f8" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en-IN" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} /></head><body><Shell>{children}</Shell></body></html>;
}
