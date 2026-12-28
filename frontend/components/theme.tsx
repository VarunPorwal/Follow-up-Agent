"use client";
import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@/lib/cn";

export type Theme = "light" | "dark" | "system";
export const THEMES: [Theme, string, typeof Sun][] = [["light", "Light", Sun], ["dark", "Dark", Moon], ["system", "System", Monitor]];

const read = (): Theme => { try { const t = localStorage.getItem("theme"); return t === "dark" || t === "system" ? t : "light"; } catch { return "light"; } };
const listen = (f: () => void) => { addEventListener("theme", f); addEventListener("storage", f); return () => { removeEventListener("theme", f); removeEventListener("storage", f); }; };
export const useTheme = () => useSyncExternalStore(listen, read, () => "light" as Theme);
export function setTheme(t: Theme) {
  try { localStorage.setItem("theme", t); } catch { /* private window: nothing to remember it in */ }
  dispatchEvent(new Event("theme"));
}

export function ThemeSwitch({ className }: { className?: string }) {
  const theme = useTheme();
  return (
    <div role="group" aria-label="Theme" className={cn("grid grid-cols-3 gap-0.5 rounded-md bg-paper p-0.5", className)}>
      {THEMES.map(([t, name, Icon]) => <button key={t} aria-pressed={theme === t} onClick={() => setTheme(t)} className={cn("flex min-h-7 items-center justify-center gap-1 rounded-[5px] text-[11px] font-medium text-mute transition-colors hover:text-ink", theme === t && "bg-raised text-ink shadow-sm")}><Icon size={13} />{name}</button>)}
    </div>
  );
}
