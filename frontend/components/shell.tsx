"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Command } from "cmdk";
import { Dialog, DropdownMenu } from "radix-ui";
import { motion, MotionConfig } from "motion/react";
import { CalendarPlus, ChartColumn, Check, ChevronRight, CircleAlert, Ellipsis, Gauge, History, LayoutDashboard, Mail, MailCheck, MailX, MessageSquareReply, MessagesSquare, Pause, Play, ReceiptText, RotateCcw, Search, Send } from "lucide-react";
import { api, StateContext, useData, useSimNow } from "@/lib/data";
import type { AppState, InvoiceRow } from "@/lib/types";
import { EASE } from "./motion";
import { showScheduler } from "./scheduler";
import { cn } from "@/lib/cn";
import { clockTime, longDay, rs, shortDay } from "@/lib/format";
import { ToastProvider, typing, useToast } from "./actions";
import { StatusChip } from "./status";
import { setTheme, THEMES, ThemeSwitch, useTheme, type Theme } from "./theme";
import { InvoiceSheet } from "./invoice-sheet";
import { ReplySheet } from "./reply-sheet";
import { ResetSheet, StartSheet } from "./start-panel";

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
  return { params, go, openInvoice: (no: string) => go({ invoice: no, reply: null, write: null }), openReply: (no?: string) => go({ reply: no ?? "1", invoice: null }) };
}

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (path === "/enter") return children;
  return <Suspense><MotionConfig reducedMotion="user"><Workspace>{children}</Workspace></MotionConfig></Suspense>;
}

function Workspace({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { data: state, error } = useData<AppState>("state");
  return (
    <StateContext.Provider value={state}>
      <ToastProvider>
        <a href="#main" className="btn fixed top-2 left-2 z-[70] -translate-y-16 focus:translate-y-0">Skip to content</a>
        <Header />
        <div className="lg:pl-56">
          <Notices state={state} unreachable={!!error} />
          <main id="main" className="mx-auto max-w-[1280px] px-4 pb-32 sm:px-6 min-[1400px]:px-8"><motion.div key={path} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: EASE }}>{children}</motion.div></main>
        </div>
        <InvoiceSheet />
        <ReplySheet />
        <StartSheet />
        <ResetSheet />
        <Palette />
      </ToastProvider>
    </StateContext.Provider>
  );
}

const SIDE = "relative flex min-h-8.5 items-center gap-2.5 rounded-md px-2.5 font-medium text-mute transition-colors hover:bg-paper hover:text-ink";
const PAGES = [["/", "Dashboard", "Home", LayoutDashboard], ["/conversations", "Conversations", "Chats", MessagesSquare], ["/invoices", "All invoices", "Invoices", ReceiptText], ["/activity", "Activity", "Activity", History]] as const;
const Mark = () => <span className="balance grid size-7 shrink-0 place-items-center rounded-[7px] text-on-solid"><MailCheck size={16} strokeWidth={2.2} /></span>;
const Count = ({ n, className }: { n?: number; className?: string }) => (n ? <span className={cn("min-w-5 rounded-full bg-[#b84f08] px-1.5 text-center text-xs leading-5 font-semibold text-white", className)}>{n}</span> : null);

/** A sidebar on wide screens. On small ones, a bar at the top and the pages within thumb reach at the bottom. */
function Header() {
  const { data: state } = useData<AppState>("state");
  const path = usePathname();
  const active = (href: string) => (path === href ? ("page" as const) : undefined);
  const tab = ([href, label, short, Icon]: (typeof PAGES)[number]) => <Link key={href} href={href} aria-label={label} aria-current={active(href)} className="relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-mute aria-[current]:text-brand"><Icon size={21} />{short}{href === "/" && <Count n={state?.attention} className="absolute top-1.5 left-1/2 ml-1.5 min-w-4 px-1 text-[10px] leading-4" />}</Link>;
  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-56 flex-col side lg:flex">
        <div className="px-3.5 pt-5"><Link href="/" className="flex items-center gap-2.5 px-1.5 text-[14px] font-semibold tracking-tight"><Mark />Follow-Up Agent</Link>
          <button onClick={() => dispatchEvent(new Event("open-palette"))} className="mt-4 flex min-h-8.5 w-full items-center gap-2.5 rounded-xl border bg-paper px-3 text-mute hover:text-ink"><Search size={16} />Search<kbd className="ml-auto font-mono text-[11px]">⌘K</kbd></button></div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-4">
          <nav aria-label="Pages" className="mt-3 space-y-0.5">
            {[...PAGES, ...(state?.has_evals ? [["/evals", "Accuracy", "Accuracy", ChartColumn] as const] : [])].map(([href, label, , Icon]) => <Link key={href} href={href} aria-current={active(href)} className={cn(SIDE, "group/nav aria-[current]:text-brand-deep")}>{active(href) && <motion.i aria-hidden layoutId="nav" transition={{ type: "spring", stiffness: 420, damping: 34 }} className="absolute inset-0 rounded-xl bg-chasing-soft" />}<Icon size={16} className="relative" /><span className="relative mr-auto">{label}</span>{href === "/" && <Count n={state?.attention} className="relative" />}</Link>)}
          </nav>
          <Tools state={state} />
        </div>
        <div className="border-t px-3.5 pt-3"><ThemeSwitch /></div>
        <div className="flex items-center justify-between px-3.5 py-2">
          {state && <p className="flex items-center gap-2 px-1.5 text-[12px] text-mute"><i aria-hidden className={cn("size-2 rounded-full", state.worker_alive && !state.sending_paused ? "bg-[#12a870]" : "bg-[#f5820b]")} />{!state.worker_alive ? "Not running" : state.sending_paused ? "Sending paused" : "Running"}</p>}
          <Clock state={state} />
        </div>
      </aside>
      <header className="sticky top-0 z-30 flex h-14 items-center bg-paper/90 px-4 backdrop-blur-md lg:hidden">
        <Link href="/" aria-label="Follow-Up, home" className="flex items-center gap-2.5 font-semibold tracking-tight"><Mark />Follow-Up Agent</Link>
        <div className="ml-auto flex items-center"><Clock state={state} /><Menu state={state} /></div>
      </header>
      <nav aria-label="Pages" className="fixed inset-x-3 bottom-3 z-30 grid h-16 grid-cols-5 rounded-2xl bg-card shadow-[0_0_0_1px_rgb(30_36_72/.08),0_14px_36px_-6px_rgb(20_24_54/.4)] lg:hidden">
        {tab(PAGES[0])}{tab(PAGES[1])}
        <Link href="/" scroll={false} aria-label="Schedule" onClick={(e) => { if (path === "/") e.preventDefault(); showScheduler(); }} className="flex flex-col items-center justify-center text-[11px] font-medium text-mute"><span className="-mt-6 mb-0.5 balance grid size-12 place-items-center rounded-full text-on-solid transition-transform active:scale-90"><CalendarPlus size={21} /></span>Schedule</Link>
        {tab(PAGES[2])}{tab(PAGES[3])}
      </nav>
    </>
  );
}

/** Everything the agent can be told to do, one click away. */
function Tools({ state }: { state?: AppState }) {
  const { go, openReply } = usePanel();
  const path = usePathname(), router = useRouter();
  const { done, failed } = useToast();
  if (!state) return null;
  const post = (to: string, body: object, text: string) => async () => { try { await api(to, body); done(text); } catch (e) { failed(e); } };
  const head = "mt-5 mb-1 px-2.5 text-[12px] text-mute";
  const tool = (label: string, Icon: typeof Send, run: () => void, end?: React.ReactNode) => <button onClick={run} className={cn(SIDE, "w-full text-left")}><Icon size={16} /><span className="mr-auto">{label}</span>{end}</button>;
  return (
    <>
      <h2 className={head}>Follow-ups</h2>
      <div className="space-y-0.5">
        {tool("Schedule one", CalendarPlus, () => { showScheduler(); if (path !== "/") router.push("/", { scroll: false }); })}
        {tool("Schedule several", Send, () => go({ start: "1" }))}
        {state.can_simulate && tool("Reply as a customer", MessageSquareReply, () => openReply())}
      </div>
      <h2 className={head}>Controls</h2>
      <div className="space-y-0.5">
        {tool(state.paused ? "Start the clock" : "Pause the clock", state.paused ? Play : Pause, post("clock", { paused: !state.paused }, state.paused ? "Clock running." : "Clock paused."))}
        <label className={cn(SIDE, "cursor-pointer")}><Gauge size={16} /><span className="sr-only">Clock speed</span>
          <select value={state.day_seconds} onChange={(e) => void post("clock", { day_seconds: +e.target.value }, "Speed changed.")()} className="-ml-1 min-w-0 flex-1 bg-transparent py-1 font-medium outline-none">{(SPEEDS.some(([s]) => s === state.day_seconds) ? SPEEDS : [[state.day_seconds, `1 day = ${state.day_seconds} s`] as [number, string], ...SPEEDS]).map(([s, l]) => <option key={s} value={s}>{l}</option>)}</select></label>
        {tool(state.sending_paused ? "Turn sending on" : "Pause all sending", state.sending_paused ? Mail : MailX, post("sending", { paused: !state.sending_paused }, state.sending_paused ? "Sending is on again." : "All sending paused."))}
        {state.can_reset && tool("Reset the demo", RotateCcw, () => go({ reset: "1" }))}
      </div>
    </>
  );
}

function Clock({ state }: { state?: AppState }) {
  const now = useSimNow(200);
  const { failed, done } = useToast();
  if (!state || !now) return <div className="h-9 w-24" />;
  const flip = async () => { try { await api("clock", { paused: !state.paused }); done(state.paused ? "Clock running." : "Clock paused. Nothing becomes due while it's stopped."); } catch (e) { failed(e); } };
  return (
    <button onClick={flip} aria-label={state.paused ? "Start the clock" : "Pause the clock"} title={`${longDay(now)}, ${clockTime(now)}. Simulated time.`} className={cn("flex h-10 items-center gap-1.5 rounded-md px-1.5 font-medium hover:bg-paper sm:gap-2 sm:px-2.5", state.paused ? "text-hold" : "text-ink")}>
      {state.paused ? <Play size={15} fill="currentColor" /> : <Pause size={15} fill="currentColor" />}<time className="whitespace-nowrap">{shortDay(now)}</time>
    </button>
  );
}

/** Controls that most visits never need. */
function Menu({ state, side = "bottom" }: { state?: AppState; side?: "top" | "bottom" }) {
  const { go, openReply } = usePanel();
  const router = useRouter(), theme = useTheme();
  const { failed, done } = useToast();
  const post = (path: string, body: object, text: string) => async () => { try { await api(path, body); done(text); } catch (e) { failed(e); } };
  const item = "flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-3 outline-none data-[highlighted]:bg-wash";
  const M = DropdownMenu;
  return (
    <M.Root>
      <M.Trigger aria-label="More" className="grid size-10 place-items-center rounded-md hover:bg-paper max-lg:-mr-2"><Ellipsis size={20} /></M.Trigger>
      <M.Portal>
        <M.Content align={side === "top" ? "start" : "end"} side={side} sideOffset={6} className="rise z-50 w-64 overlay rounded-lg p-1.5 text-ink">
          {state?.can_simulate && <M.Item className={item} onSelect={() => openReply()}>Reply as a customer<kbd className="ml-auto font-mono text-xs text-mute">R</kbd></M.Item>}
          <M.Item className={item} onSelect={() => go({ start: "1" })}>Schedule several</M.Item>
          <M.Item className={item} onSelect={() => setTimeout(() => dispatchEvent(new Event("open-palette")), 0)}>Search<kbd className="ml-auto font-mono text-xs text-mute">⌘K</kbd></M.Item>
          <M.Sub>
            <M.SubTrigger className={item}>Clock speed<ChevronRight size={15} className="ml-auto text-mute" /></M.SubTrigger>
            <M.Portal><M.SubContent sideOffset={4} collisionPadding={12} className="z-50 w-48 overlay rounded-lg p-1.5">
              <M.RadioGroup value={String(state?.day_seconds)} onValueChange={(v) => void post("clock", { day_seconds: +v }, "Speed changed.")()}>
                {SPEEDS.map(([s, l]) => <M.RadioItem key={s} value={String(s)} className={cn(item, "justify-between data-[state=checked]:font-semibold")}>{l}<M.ItemIndicator><Check size={15} /></M.ItemIndicator></M.RadioItem>)}
              </M.RadioGroup>
            </M.SubContent></M.Portal>
          </M.Sub>
          <M.Sub>
            <M.SubTrigger className={item}>Theme<ChevronRight size={15} className="ml-auto text-mute" /></M.SubTrigger>
            <M.Portal><M.SubContent sideOffset={4} collisionPadding={12} className="z-50 w-40 overlay rounded-lg p-1.5 text-ink">
              <M.RadioGroup value={theme} onValueChange={(v) => setTheme(v as Theme)}>
                {THEMES.map(([t, name]) => <M.RadioItem key={t} value={t} className={cn(item, "justify-between")}>{name}<M.ItemIndicator><Check size={15} /></M.ItemIndicator></M.RadioItem>)}
              </M.RadioGroup>
            </M.SubContent></M.Portal>
          </M.Sub>
          {state && <M.Item className={item} onSelect={post("sending", { paused: !state.sending_paused }, state.sending_paused ? "Sending is on again." : "All sending paused.")}>{state.sending_paused ? "Turn sending on" : "Pause all sending"}</M.Item>}
          {state?.has_evals && <M.Item className={item} onSelect={() => router.push("/evals")}>Accuracy</M.Item>}
          {state?.can_reset && <M.Item className={item} onSelect={() => go({ reset: "1" })}>Reset the demo</M.Item>}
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
          <p className="mx-auto flex max-w-[1280px] flex-wrap items-center gap-2.5 py-2 font-medium">{n.bad ? <CircleAlert size={16} /> : <MailX size={16} />}{n.text}{n.action}</p>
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
  const group = "[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:text-mute";
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-[#0a0d1c]/40 animate-[fade_.15s_both]" />
        <Dialog.Content aria-describedby={undefined} className="rise fixed inset-x-4 top-[12vh] z-[61] mx-auto max-w-xl overflow-hidden overlay rounded-lg outline-none">
          <Dialog.Title className="sr-only">Search and commands</Dialog.Title>
          <Command loop>
            <Command.Input placeholder="Find an invoice or customer, or type a command" className="w-full border-b px-4 py-3.5 text-[14px] outline-none placeholder:text-mute" />
            <Command.List className="max-h-[56vh] overflow-y-auto p-1.5">
              <Command.Empty className="px-3 py-8 text-center text-mute">Nothing matches that.</Command.Empty>
              <Command.Group heading="Commands" className={group}>
                {state && <Command.Item className={item} onSelect={post("clock", { paused: !state.paused }, state.paused ? "Clock running." : "Clock paused.")}>{state.paused ? "Start the clock" : "Pause the clock"}</Command.Item>}
                {state && <Command.Item className={item} onSelect={post("sending", { paused: !state.sending_paused }, state.sending_paused ? "Sending is on again." : "All sending paused.")}>{state.sending_paused ? "Turn sending on" : "Pause all sending"}</Command.Item>}
                <Command.Item className={item} onSelect={run(() => go({ start: "1" }))}>Schedule several follow-ups</Command.Item>
                <Command.Item className={item} onSelect={run(() => openReply())}>Reply as a customer</Command.Item>
                {THEMES.map(([t, name]) => <Command.Item key={t} className={item} onSelect={run(() => setTheme(t))}>{name} theme</Command.Item>)}
                <Command.Item className={item} onSelect={run(() => router.push("/"))}>Go to the dashboard</Command.Item>
                <Command.Item className={item} onSelect={run(() => router.push("/conversations"))}>Go to Conversations</Command.Item>
                <Command.Item className={item} onSelect={run(() => router.push("/invoices"))}>Go to All invoices</Command.Item>
                <Command.Item className={item} onSelect={run(() => router.push("/activity"))}>Go to Activity</Command.Item>
                {state?.has_evals && <Command.Item className={item} onSelect={run(() => router.push("/evals"))}>Go to Accuracy</Command.Item>}
                {state?.can_reset && <Command.Item className={item} onSelect={run(() => go({ reset: "1" }))}>Reset the demo</Command.Item>}
              </Command.Group>
              <Command.Group heading="Invoices" className={group}>
                {invoices?.map((i) => (
                  <Command.Item key={i.invoice_no} value={`${i.invoice_no} ${i.customer} ${i.contact_name}`} className={item} onSelect={run(() => openInvoice(i.invoice_no))}>
                    <span className="w-16 font-mono text-[12px]">{i.invoice_no}</span><span className="flex-1 truncate">{i.customer}</span><span className="text-mute">{rs(i.balance)}</span><StatusChip status={i.status} />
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
