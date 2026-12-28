"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { CheckCircle2, CircleAlert, Undo2, X } from "lucide-react";
import { api, ApiError, refresh, useAppState } from "@/lib/data";

type Toast = { id: number; text: string; undoId?: number | null; bad?: boolean };
const Ctx = createContext<{ done: (text: string, undoId?: number | null) => void; failed: (e: unknown) => void }>({ done: () => {}, failed: () => {} });
export const useToast = () => useContext(Ctx);

/** One message at a time. Undo stays for the ten real seconds the backend allows. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, set] = useState<Toast | null>(null);
  const undoSeconds = useAppState()?.undo_seconds ?? 10;
  const next = useRef(1);
  const show = useCallback((t: Omit<Toast, "id">) => set({ ...t, id: next.current++ }), []);
  const done = useCallback((text: string, undoId?: number | null) => { show({ text, undoId }); refresh(); }, [show]);
  const failed = useCallback((e: unknown) => { show({ text: e instanceof ApiError ? e.message : "Something went wrong. Try again.", bad: true }); refresh(); }, [show]);
  const undo = useCallback(async () => {
    if (!toast?.undoId) return;
    const id = toast.undoId;
    set(null);
    try { await api(`undo/${id}`, {}); done("Undone. Everything is as it was."); } catch (e) { failed(e); }
  }, [toast, done, failed]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => set(null), toast.undoId ? undoSeconds * 1000 : toast.bad ? 8000 : 4000);
    return () => clearTimeout(t);
  }, [toast, undoSeconds]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "z" && !e.metaKey && !e.ctrlKey && !typing(e) && toast?.undoId) { e.preventDefault(); void undo(); }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [toast, undo]);
  return (
    <Ctx.Provider value={{ done, failed }}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-5 max-lg:bottom-24 z-[60] flex justify-center px-4 lg:justify-end lg:px-6">
        {toast && (
          <div key={toast.id} className="rise pointer-events-auto relative flex max-w-xl items-center gap-3 overflow-hidden rounded-lg bg-[#12152a] py-2.5 pr-2 pl-4 text-white shadow-[0_10px_30px_rgb(21_24_27/.28)]">
            {toast.bad ? <CircleAlert size={18} className="shrink-0 text-[#ff9b8f]" /> : <CheckCircle2 size={18} className="shrink-0 text-[#9fd0ff]" />}
            <span>{toast.text}</span>
            {toast.undoId && <button onClick={undo} className="flex items-center gap-1.5 rounded px-2.5 py-1 font-semibold text-[#9fd0ff] hover:bg-white/10 focus-visible:outline-white"><Undo2 size={15} />Undo <kbd className="font-mono text-xs opacity-80">Z</kbd></button>}
            <button onClick={() => set(null)} aria-label="Dismiss" className="rounded p-1.5 text-white/70 hover:bg-white/10 hover:text-white focus-visible:outline-white"><X size={15} /></button>
            {toast.undoId && <i aria-hidden className="undo-bar absolute inset-x-0 bottom-0 h-[3px] origin-left bg-[#5b8cff]" style={{ animation: `drain ${undoSeconds}s linear both` }} />}
          </div>
        )}
      </div>
    </Ctx.Provider>
  );
}

export const typing = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
};
