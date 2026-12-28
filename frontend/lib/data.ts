"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AppState } from "./types";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new ApiError("Can't reach the workspace server. Check your connection.", 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && typeof location !== "undefined") location.href = "/enter";
    const detail = data?.detail;
    throw new ApiError(typeof detail === "string" ? detail : "That didn't work. Check what you entered and try again.", res.status);
  }
  return data as T;
}

/* A tiny shared cache: every component asking for the same path shares one poll. */
type Entry = { data: unknown; error: ApiError | null; at: number; text: string; subs: Set<() => void>; timer: ReturnType<typeof setTimeout> | null; busy: boolean; again: boolean };
const cache = new Map<string, Entry>();
/* The state is small, so it is asked for every second. It carries a version that moves when anything is saved, and only then are the lists fetched again. */
let version: string | null = null;
const wait = (path: string) => (version === null ? 3000 : path === "state" ? 1000 : 10_000);

function entry(path: string): Entry {
  let e = cache.get(path);
  if (!e) cache.set(path, (e = { data: undefined, error: null, at: 0, text: "", subs: new Set(), timer: null, busy: false, again: false }));
  return e;
}
async function load(path: string) {
  const e = entry(path);
  if (e.busy) { e.again = true; return; }
  e.busy = true;
  if (e.timer) clearTimeout(e.timer);
  try {
    const data = await api<unknown>(path);
    const text = JSON.stringify(data);
    if (text !== e.text || e.error) { e.data = data; e.text = text; e.at = performance.now(); e.error = null; e.subs.forEach((f) => f()); }
  } catch (err) {
    e.error = err as ApiError;
    e.subs.forEach((f) => f());
  }
  e.busy = false;
  if (path === "state" && !e.error) {
    const next = (e.data as AppState).version ?? null, moved = next !== version;
    version = next;
    if (moved) cache.forEach((o, p) => { if (p !== "state" && o.subs.size) void load(p); });
  }
  if (e.again) { e.again = false; void load(path); return; }
  if (e.subs.size) e.timer = setTimeout(() => (document.hidden ? null : void load(path)), wait(path));
}
/** Fetch something the person is about to open, so it is there when they do. */
export function prefetch(path: string) {
  const e = entry(path);
  if (e.data === undefined && !e.busy) void load(path);
}
/** Look again now instead of at the next poll, unless a look is already under way. */
export function poke(path: string) {
  if (!entry(path).busy) void load(path);
}
/** Reload everything on screen, straight after an action. */
export function refresh() {
  cache.forEach((e, path) => { if (e.subs.size) void load(path); else cache.delete(path); });
}
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

export function useData<T>(path: string | null): { data: T | undefined; error: ApiError | null } {
  const sub = useCallback((f: () => void) => {
    if (!path) return () => {};
    const e = entry(path);
    e.subs.add(f);
    if (e.subs.size === 1) void load(path);
    return () => { e.subs.delete(f); if (!e.subs.size && e.timer) clearTimeout(e.timer); };
  }, [path]);
  const data = useSyncExternalStore(sub, () => (path ? entry(path).data : undefined), () => undefined);
  const error = useSyncExternalStore(sub, () => (path ? entry(path).error : null), () => null);
  return { data: data as T | undefined, error };
}

/* Simulated time, worked out in the browser between polls. */
export const StateContext = createContext<AppState | undefined>(undefined);
export const useAppState = () => useContext(StateContext);

export function useSimClock() {
  const state = useAppState();
  const base = useRef({ sim: 0, real: 0, rate: 0 });
  useEffect(() => {
    if (state) base.current = { sim: Date.parse(state.sim_now), real: performance.now(), rate: state.paused ? 0 : 86400 / state.day_seconds };
  }, [state]);
  return useCallback(() => base.current.sim + (performance.now() - base.current.real) * base.current.rate, []);
}
/** Stops the clock while someone writes, so nothing goes out mid-sentence. It restarts only if it was running before. */
export function useHoldClock() {
  const state = useAppState();
  const held = useRef(false), running = !!state && !state.paused;
  const release = useCallback(() => { if (held.current) { held.current = false; api("clock", { paused: false }).then(refresh, () => {}); } }, []);
  const hold = () => { if (running && !held.current) { held.current = true; api("clock", { paused: true }).then(refresh, () => {}); } };
  useEffect(() => release, [release]);
  return { hold, release };
}
/** The simulated time as state, refreshed a few times a second. For text, not for animation. */
export function useSimNow(ms = 250) {
  const read = useSimClock();
  const [now, set] = useState(0);
  useEffect(() => {
    const tick = () => { const n = read(); if (n > 1e9) set(n); };
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, ms);
    return () => { clearInterval(t); clearTimeout(first); };
  }, [read, ms]);
  return now;
}
