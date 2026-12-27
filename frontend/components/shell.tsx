"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Command } from "cmdk";
import { Dialog, DropdownMenu } from "radix-ui";
import { Check, ChevronRight, CircleAlert, Ellipsis, MailX, Pause, Play, Send } from "lucide-react";
import { api, StateContext, useData, useSimNow } from "@/lib/data";
import type { AppState, InvoiceRow } from "@/lib/types";
import { cn } from "@/lib/cn";
import { clockTime, longDay, rs, shortDay } from "@/lib/format";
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
        <main id="main" className="mx-auto max-w-[1240px] px-4 pb-24 sm:px-6">{children}</main>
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
  const tabs: [string, string, string][] = [["/", "Needs attention", "Decide"], ["/invoices", "All invoices", "Invoices"], ["/activity", "Activity", "Activity"]];
  return (
    <header className="sticky top-0 z-30 bg-desk text-white">
      <div className="mx-auto flex h-14 max-w-[1240px] items-center px-4 sm:gap-x-2 sm:px-6">
        <Link href="/" aria-label="Follow-Up, home" className="mr-1.5 shrink-0 sm:mr-4 focus-visible:outline-marker">
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden><rect width="32" height="32" rx="7" fill="#17212B" /><rect x="6" y="14" width="20" height="4" fill="#FFE45C" /><path d="M20 7v18" stroke="#fff" strokeWidth="2.5" /></svg>
        </Link>
        <nav aria-label="Pages" className="flex h-full">
          {tabs.map(([href, label, short]) => (
            <Link key={href} href={href} aria-label={label} aria-current={path === href ? "page" : undefined} className={cn("relative flex items-center gap-1.5 px-1.5 font-medium whitespace-nowrap text-white/70 hover:text-white focus-visible:outline-marker sm:px-3", path === href && "text-white after:absolute after:inset-x-2 after:bottom-0 after:h-1 after:bg-marker sm:after:inset-x-3")}>
              <span className="sm:hidden">{short}</span><span className="max-sm:hidden">{label}</span>
              {href === "/" && !!state?.attention && <span className="min-w-5 rounded-full bg-marker px-1.5 text-center text-xs leading-5 font-semibold text-ink">{state.attention}</span>}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center"><Clock state={state} /><Menu state={state} /></div>
      </div>
    </header>
  );
}

function Clock({ state }: { state?: AppState }) {
  const now = useSimNow(200);
  const { failed, done } = useToast();
  if (!state || !now) return <div className="h-9 w-24" />;
  const flip = async () => { try { await api("clock", { paused: !state.paused }); done(state.paused ? "Clock running." : "Clock paused. Nothing becomes due while it's stopped."); } catch (e) { failed(e); } };
  return (
    <button onClick={flip} aria-label={state.paused ? "Start the clock" : "Pause the clock"} title={`${longDay(now)}, ${clockTime(now)}. Simulated time.`} className={cn("flex h-10 items-center gap-1.5 rounded-full px-1.5 font-medium hover:bg-white/12 sm:gap-2 sm:px-3 focus-visible:outline-marker", state.paused && "text-marker")}>
      {state.paused ? <Play size={15} fill="currentColor" /> : <Pause size={15} fill="currentColor" />}<time className="whitespace-nowrap">{shortDay(now)}</time>
    </button>
  );
}

/** Controls that most visits never need. */
function Menu({ state }: { state?: AppState }) {
  const { go, openReply } = usePanel();
  const router = useRouter();
  const { failed, done } = useToast();
  const post = (path: string, body: object, text: string) => async () => { try { await api(path, body); done(text); } catch (e) { failed(e); } };
  const item = "flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-3 outline-none data-[highlighted]:bg-[#e9f2f2]";
  const M = DropdownMenu;
  return (
    <M.Root>
      <M.Trigger aria-label="More" className="-mr-2 grid size-10 place-items-center rounded-full hover:bg-white/12 focus-visible:outline-marker"><Ellipsis size={20} /></M.Trigger>
      <M.Portal>
        <M.Content align="end" sideOffset={6} className="rise z-50 w-64 rounded-lg bg-white p-1.5 text-ink shadow-[0_18px_50px_rgb(3_30_34/.3)]">
          {state?.can_simulate && <M.Item className={item} onSelect={() => openReply()}>Reply as a customer<kbd className="ml-auto font-mono text-xs text-mute">R</kbd></M.Item>}
          <M.Item className={item} onSelect={() => go({ start: "1" })}>Start chasing more</M.Item>
          <M.Item className={item} onSelect={() => setTimeout(() => dispatchEvent(new Event("open-palette")), 0)}>Search<kbd className="ml-auto font-mono text-xs text-mute">⌘K</kbd></M.Item>
          <M.Sub>
            <M.SubTrigger className={item}>Clock speed<ChevronRight size={15} className="ml-auto text-mute" /></M.SubTrigger>
            <M.Portal><M.SubContent sideOffset={4} collisionPadding={12} className="z-50 w-48 rounded-lg bg-white p-1.5 shadow-[0_18px_50px_rgb(3_30_34/.3)]">
              <M.RadioGroup value={String(state?.day_seconds)} onValueChange={(v) => void post("clock", { day_seconds: +v }, "Speed changed.")()}>
                {SPEEDS.map(([s, l]) => <M.RadioItem key={s} value={String(s)} className={cn(item, "justify-between data-[state=checked]:font-semibold")}>{l}<M.ItemIndicator><Check size={15} /></M.ItemIndicator></M.RadioItem>)}
              </M.RadioGroup>
            </M.SubContent></M.Portal>
          </M.Sub>
          {state && <M.Item className={item} onSelect={post("sending", { paused: !state.sending_paused }, state.sending_paused ? "Sending is on again." : "All sending paused.")}>{state.sending_paused ? "Turn sending on" : "Pause all sending"}</M.Item>}
          {state?.has_evals && <M.Item className={item} onSelect={() => router.push("/evals")}>How well it reads</M.Item>}
        </M.Content>
      </M.Portal>
    </M.Root>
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
    if (state.ai_error) list.push({ text: `${state.ai_error}`, bad: true });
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
          <p className="mx-auto flex max-w-[1240px] flex-wrap items-center gap-2.5 py-2 font-medium">{n.bad ? <CircleAlert size={16} /> : <MailX size={16} />}{n.text}{n.action}</p>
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
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e) || document.querySelector('[role="dialog"], [role="menu"]')) return;
      if (e.key === "/") { e.preventDefault(); setOpen(true); }
      if (e.key === "r") { e.preventDefault(); openReply(); }
    };
    const show = () => setOpen(true);
    addEventListener("keydown", key); addEventListener("open-palette", show);
    return () => { removeEventListener("keydown", key); removeEventListener("open-palette", show); };
  }, [openReply]);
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
