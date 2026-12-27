"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Command } from "cmdk";
import { Dialog } from "radix-ui";
import { CircleAlert, MailX, MessageSquareReply, Pause, Play, Search, Send } from "lucide-react";
import { api, StateContext, useData, useSimNow } from "@/lib/data";
import type { AppState, InvoiceRow } from "@/lib/types";
import { cn } from "@/lib/cn";
import { clockTime, duration, longDay, rs, shortDay } from "@/lib/format";
import { ToastProvider, typing, useToast } from "./actions";
import { StatusChip } from "./status";
import { InvoiceSheet } from "./invoice-sheet";
import { ReplySheet } from "./reply-sheet";
import { StartSheet } from "./start-panel";

const SPEEDS: [number, string][] = [[10, "1 day = 10 s"], [20, "1 day = 20 s"], [60, "1 day = 1 min"], [300, "1 day = 5 min"], [86400, "Real time"]];

/** Panels live in the address bar, so a link or the back button always works. */
export function usePanel() {
  const router = useRouter(), path = usePathname(), params = useSearchParams();
  const go = useCallback((changes: Record<string, string | null>, replace = false) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) if (v === null) p.delete(k); else p.set(k, v);
    const url = p.size ? `${path}?${p}` : path;
    if (replace) router.replace(url, { scroll: false }); else router.push(url, { scroll: false });
  }, [router, path, params]);
  return { params, go, openInvoice: (no: string) => go({ invoice: no, reply: null }), openReply: (no?: string) => go({ reply: no ?? "1", invoice: null }) };
}

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (path === "/enter") return children;
  return <Suspense><Workspace>{children}</Workspace></Suspense>;
}

function Workspace({ children }: { children: React.ReactNode }) {
  const { data: state, error } = useData<AppState>("state");
  return (
    <StateContext.Provider value={state}>
      <ToastProvider>
        <a href="#main" className="btn fixed top-2 left-2 z-[70] -translate-y-16 focus:translate-y-0">Skip to content</a>
        <Header />
        <Notices state={state} unreachable={!!error} />
        <main id="main" className="mx-auto max-w-[1440px] px-4 pb-24 sm:px-6">{children}</main>
        <InvoiceSheet />
        <ReplySheet />
        <StartSheet />
        <Palette />
      </ToastProvider>
    </StateContext.Provider>
  );
}

function Header() {
  const { data: state } = useData<AppState>("state");
  const path = usePathname();
  const { openReply } = usePanel();
  const tabs = [["/", "Needs attention"], ["/invoices", "All invoices"], ["/activity", "Activity"], ...(state?.has_evals ? [["/evals", "Evals"]] : [])];
  return (
    <header className="sticky top-0 z-30 border-b bg-card/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-5 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2 py-3 font-semibold tracking-tight whitespace-nowrap">
          <svg width="20" height="20" viewBox="0 0 32 32" aria-hidden><rect width="32" height="32" rx="7" fill="#17212B" /><rect x="6" y="14" width="20" height="4" fill="#FFE45C" /><path d="M20 7v18" stroke="#fff" strokeWidth="2.5" /></svg>
          Follow-Up
        </Link>
        <nav aria-label="Pages" className="order-3 -mx-4 flex w-screen overflow-x-auto px-4 sm:mx-0 sm:w-auto sm:px-0 lg:order-none">
          {tabs.map(([href, label]) => (
            <Link key={href} href={href} aria-current={path === href ? "page" : undefined} className={cn("relative flex items-center gap-2 px-3 py-3.5 font-medium whitespace-nowrap text-mute hover:text-ink", path === href && "text-ink after:absolute after:inset-x-3 after:bottom-0 after:h-[3px] after:bg-marker")}>
              {label}
              {href === "/" && !!state?.attention && <span className="min-w-5 rounded-full bg-ink px-1.5 text-center text-xs leading-5 font-semibold text-white">{state.attention}</span>}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-1.5 py-2">
          <Clock state={state} />
          <button className="btn btn-quiet hidden px-2.5 md:inline-flex" onClick={() => dispatchEvent(new Event("open-palette"))} aria-label="Search and commands"><Search size={17} /><kbd className="font-mono text-xs text-mute">⌘K</kbd></button>
          <button className="btn" onClick={() => openReply()}><MessageSquareReply size={16} /><span className="hidden sm:inline">Reply as customer</span></button>
        </div>
      </div>
    </header>
  );
}

function Clock({ state }: { state?: AppState }) {
  const now = useSimNow(200);
  const { failed, done } = useToast();
  if (!state || !now) return <div className="h-9 w-56" />;
  const set = async (body: object) => { try { await api("clock", body); done("paused" in body ? (body.paused ? "Clock paused. Nothing becomes due while it's stopped." : "Clock running.") : "Speed changed."); } catch (e) { failed(e); } };
  return (
    <div className={cn("flex h-9 items-center rounded-md border pr-1 pl-1", state.paused && "bg-hold-soft/60")}>
      <button onClick={() => set({ paused: !state.paused })} aria-label={state.paused ? "Start the clock" : "Pause the clock"} className="grid size-7 place-items-center rounded text-ink hover:bg-ink/7">{state.paused ? <Play size={15} fill="currentColor" /> : <Pause size={15} fill="currentColor" />}</button>
      <time className={cn("px-1.5 whitespace-nowrap", state.paused ? "sm:w-[10.4rem]" : "w-[7rem]")} title={`${longDay(now)}, simulated`}><b className="font-semibold">{shortDay(now)}</b> <span className="font-mono text-[13px] text-mute">{clockTime(now)}</span>{state.paused && <span className="ml-1.5 text-xs font-medium text-hold max-sm:sr-only">paused</span>}</time>
      <label className="hidden sm:block"><span className="sr-only">Speed</span>
        <select value={state.day_seconds} onChange={(e) => set({ day_seconds: +e.target.value })} className="h-7 rounded border-l bg-transparent pl-2 text-[13px] text-mute hover:text-ink">
          {!SPEEDS.some(([s]) => s === state.day_seconds) && <option value={state.day_seconds}>1 day = {duration(state.day_seconds)}</option>}
          {SPEEDS.map(([s, l]) => <option key={s} value={s}>{l}</option>)}
        </select>
      </label>
    </div>
  );
}

/** Only speaks up when something is wrong or switched off. */
function Notices({ state, unreachable }: { state?: AppState; unreachable: boolean }) {
  const { failed, done } = useToast();
  const list: { text: string; bad?: boolean; action?: React.ReactNode }[] = [];
  if (unreachable) list.push({ text: "Can't reach the agent. What you see may be out of date. Trying again every few seconds.", bad: true });
  else if (state) {
    if (!state.worker_alive) list.push({ text: "The agent isn't running, so no email is being sent or read.", bad: true });
    if (state.mail_error) list.push({ text: `${state.mail_error} The agent keeps trying.`, bad: true });
    if (state.ai_error) list.push({ text: `${state.ai_error} Replies go to a person until it answers.`, bad: true });
    if (state.sending_paused) list.push({
      text: state.emails_this_run >= state.max_emails ? `Sending stopped at the safety limit of ${state.max_emails} emails.` : "All sending is paused. Replies are still read.",
      action: <button className="btn btn-primary min-h-7 px-2.5" onClick={async () => { try { await api("sending", { paused: false }); done("Sending is on again."); } catch (e) { failed(e); } }}><Send size={14} />Turn sending on</button>,
    });
  }
  if (!list.length) return null;
  return (
    <div role="status" className="border-b bg-card">
      {list.map((n) => (
        <div key={n.text} className={cn("px-4 sm:px-6", n.bad ? "bg-disputed-soft text-disputed" : "bg-hold-soft text-hold")}>
          <p className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-2.5 py-2 font-medium">{n.bad ? <CircleAlert size={16} /> : <MailX size={16} />}{n.text}{n.action}</p>
        </div>
      ))}
    </div>
  );
}

function Palette() {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const { openInvoice, openReply, go } = usePanel();
  const { data: state } = useData<AppState>("state");
  const { data: invoices } = useData<InvoiceRow[]>(open ? "invoices" : null);
  const { done, failed } = useToast();
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setOpen((o) => !o); }
      if (e.key === "/" && !typing(e)) { e.preventDefault(); setOpen(true); }
    };
    const show = () => setOpen(true);
    addEventListener("keydown", key); addEventListener("open-palette", show);
    return () => { removeEventListener("keydown", key); removeEventListener("open-palette", show); };
  }, []);
  const run = (f: () => unknown) => () => { setOpen(false); void f(); };
  const post = (path: string, body: object, text: string) => run(async () => { try { await api(path, body); done(text); } catch (e) { failed(e); } });
  const item = "flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 data-[selected=true]:bg-paper";
  const group = "[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[13px] [&_[cmdk-group-heading]]:text-mute";
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-ink/25 animate-[fade_.15s_both]" />
        <Dialog.Content aria-describedby={undefined} className="rise fixed inset-x-4 top-[12vh] z-[61] mx-auto max-w-xl overflow-hidden rounded-lg bg-card shadow-[0_24px_70px_rgb(23_33_43/.3)] outline-none">
          <Dialog.Title className="sr-only">Search and commands</Dialog.Title>
          <Command loop>
            <Command.Input placeholder="Find an invoice or customer, or type a command" className="w-full border-b px-4 py-3.5 text-base outline-none placeholder:text-mute" />
            <Command.List className="max-h-[56vh] overflow-y-auto p-1.5">
              <Command.Empty className="px-3 py-8 text-center text-mute">Nothing matches that.</Command.Empty>
              <Command.Group heading="Commands" className={group}>
                {state && <Command.Item className={item} onSelect={post("clock", { paused: !state.paused }, state.paused ? "Clock running." : "Clock paused.")}>{state.paused ? "Start the clock" : "Pause the clock"}</Command.Item>}
                {state && <Command.Item className={item} onSelect={post("sending", { paused: !state.sending_paused }, state.sending_paused ? "Sending is on again." : "All sending paused.")}>{state.sending_paused ? "Turn sending on" : "Pause all sending"}</Command.Item>}
                <Command.Item className={item} onSelect={run(() => go({ start: "1" }))}>Start chasing more invoices</Command.Item>
                <Command.Item className={item} onSelect={run(() => openReply())}>Reply as a customer</Command.Item>
                <Command.Item className={item} onSelect={run(() => router.push("/"))}>Go to Needs attention</Command.Item>
                <Command.Item className={item} onSelect={run(() => router.push("/invoices"))}>Go to All invoices</Command.Item>
                <Command.Item className={item} onSelect={run(() => router.push("/activity"))}>Go to Activity</Command.Item>
              </Command.Group>
              <Command.Group heading="Invoices" className={group}>
                {invoices?.map((i) => (
                  <Command.Item key={i.invoice_no} value={`${i.invoice_no} ${i.customer} ${i.contact_name}`} className={item} onSelect={run(() => openInvoice(i.invoice_no))}>
                    <span className="w-16 font-mono text-[13px]">{i.invoice_no}</span><span className="flex-1 truncate">{i.customer}</span><span className="text-mute">{rs(i.balance)}</span><StatusChip status={i.status} />
                  </Command.Item>
                ))}
              </Command.Group>
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
