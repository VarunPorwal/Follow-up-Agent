"use client";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Ear, Play, ScanText, Send, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { AnimatePresence, motion, useInView, useReducedMotion } from "motion/react";
import type { AppState, InvoiceRow, LogEvent } from "@/lib/types";
import { api, useData, useSimNow } from "@/lib/data";
import { cn } from "@/lib/cn";
import { agentStatus, plural, rs, shortDay } from "@/lib/format";
import { useToast } from "./actions";
import { EASE } from "./motion";
import { usePanel } from "./shell";

const STAGES = [["Send", Send], ["Listen", Ear], ["Read", ScanText], ["Check", ShieldCheck], ["Act", Zap]] as const;
const SEND = 0, LISTEN = 1, READ = 2, ACT = 4;
/** The steps each kind of event really went through. */
const PATH: Record<string, number[]> = { email_sent: [SEND, LISTEN], reply_received: [LISTEN, READ], reply_acted: [READ, 3, ACT], email_skipped: [ACT], promise_missed: [ACT], playbook_finished: [ACT] };
const COLOUR: Record<string, string> = { email_sent: "#8ea4ff", reply_received: "#c9a4ff", reply_acted: "#5fe0b0", email_skipped: "#aab2d5", promise_missed: "#ffbd73", playbook_finished: "#ffbd73" };
const STEP = 850;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Plays new log entries through the steps, one at a time. Nothing moves unless the agent did something. */
function useAgentRun() {
  const { data } = useData<LogEvent[]>(`events?type=${Object.keys(PATH).join(",")}&limit=6`);
  const [now, setNow] = useState<{ event: LogEvent; stage: number | null } | null>(null);
  const seen = useRef<number | null>(null), queue = useRef<LogEvent[]>([]), playing = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!data) return;
    const newest = data[0]?.id ?? 0;
    if (seen.current === null || newest < seen.current) {  // first look, or the demo was reset
      seen.current = newest; queue.current = [];
      setNow(data[0] ? { event: data[0], stage: null } : null);
      return;
    }
    const last = seen.current;
    queue.current = [...queue.current, ...data.filter((e) => e.id > last).reverse()].slice(-4);
    seen.current = newest;
    if (playing.current || !queue.current.length) return;
    playing.current = true;
    void (async () => {
      let event: LogEvent | undefined;
      while (alive.current && (event = queue.current.shift())) {
        for (const stage of PATH[event.type]) { if (!alive.current) break; setNow({ event, stage }); await wait(STEP); }
        await wait(500);
      }
      playing.current = false;
      if (alive.current) setNow((n) => n && { ...n, stage: null });
    })();
  }, [data]);
  return { events: data, now };
}

/** Text that appears as if it is being written. */
function Typed({ text }: { text: string }) {
  const still = useReducedMotion(), [n, setN] = useState(0);
  useEffect(() => {
    if (still) return;
    let i = 0;
    const t = setInterval(() => { i += 2; setN(i); if (i >= text.length) clearInterval(t); }, 18);
    return () => clearInterval(t);
  }, [text, still]);
  const shown = still ? text.length : n;
  return <><span className="sr-only">{text}</span><span aria-hidden>{text.slice(0, shown)}{shown < text.length && <i className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] bg-[#8ea4ff]" />}<span className="opacity-0">{text.slice(shown)}</span></span></>;
}

/** The next email, counted down in real seconds. */
function Countdown({ state, invoices, short }: { state: AppState; invoices: InvoiceRow[]; short?: boolean }) {
  const now = useSimNow(500);
  const next = invoices.filter((i) => i.status === "CHASING" && i.next.at).sort((a, b) => a.next.at!.localeCompare(b.next.at!))[0];
  if (!next || !now) return short ? null : <>No emails planned</>;
  const s = Math.max(0, Math.round(((Date.parse(next.next.at!) - now) / 864e5) * state.day_seconds));
  const when = state.paused ? shortDay(next.next.at!) : s < 1 ? "now" : s < 90 ? `in ${s} s` : s < 5400 ? `in ${Math.round(s / 60)} min` : shortDay(next.next.at!);
  return short ? <>Next email {when}</> : <>Next email to <b className="font-medium text-white">{next.customer}</b> <span className="whitespace-nowrap">{when}</span></>;
}

/** One line while nothing happens, the full panel while the agent works. It never changes size under someone who is using the list below it. */
function useOpen(busy: boolean, start: boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(start), [chosen, choose] = useState<boolean | null>(null);
  useEffect(() => {
    if (chosen !== null || busy === open || (start && !busy)) return;
    const move = () => { if (scrollY < 60 && !document.querySelector('#queue:hover, #queue:focus-within, #queue [aria-expanded="true"], [role="dialog"]')) setOpen(busy); };
    const t = busy ? setInterval(move, 200) : setInterval(move, 5000);
    return () => clearInterval(t);
  }, [busy, open, chosen, start]);
  return [chosen ?? open, choose];
}

export function AgentConsole({ state, invoices }: { state: AppState; invoices: InvoiceRow[] }) {
  const { events, now } = useAgentRun();
  const { openInvoice } = usePanel();
  const { done, failed } = useToast();
  const box = useRef<HTMLElement>(null), here = useInView(box, { initial: true, margin: "-60px 0px 0px 0px" });
  const status = agentStatus(state), stopped = !state.worker_alive || state.sending_paused ? status.text : null;
  const work = state.counts.CHASING + state.counts.PROMISED > 0 || state.attention > 0;
  const on = !stopped && !state.paused, busy = now?.stage ?? null, at = busy ?? (on ? LISTEN : null);
  const tint = busy !== null && now ? COLOUR[now.event.type] : "#8ea4ff";
  const title = stopped ?? (busy !== null ? ["Sending an email", now!.event.type === "email_sent" ? "Email sent" : "A reply came in", "Reading the reply", "Checking the facts", PATH[now!.event.type].length > 1 ? "Acting on it" : "Updating an invoice"][busy] : status.text);
  const [open, setOpen] = useOpen(busy !== null, !work);
  const line = now ? `${now.event.customer ? `${now.event.customer}: ` : ""}${now.event.reason}` : `${plural(invoices.length, "overdue invoice")} worth ${rs(state.outstanding)}. Start a chase and watch each step here.`;
  const start = async () => { try { await api("clock", { paused: false }); done("Clock running."); } catch (e) { failed(e); } };
  return (
    <>
      <motion.section ref={box} aria-label="Agent" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); e.currentTarget.style.setProperty("--x", `${e.clientX - r.left}px`); e.currentTarget.style.setProperty("--y", `${e.clientY - r.top}px`); }}
        className="agent on-dark group/agent relative mb-4 grid overflow-hidden rounded-2xl text-white">
        <div className="relative min-w-0 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-3.5">
            <span aria-hidden className="relative grid size-9 shrink-0 place-items-center">
              {on && <i className="absolute inset-0 animate-ping rounded-full border [animation-duration:2.4s] motion-reduce:hidden" style={{ borderColor: tint }} />}
              <i className={cn("orb absolute inset-0 rounded-full", on && "orb-on", busy !== null && "orb-busy")} style={{ "--tint": tint } as React.CSSProperties} />
              <Sparkles size={16} className="relative" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="flex flex-wrap items-center gap-x-3 text-[15px] font-semibold"><AnimatePresence mode="wait" initial={false}><motion.span key={title} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.16 }}>{title}</motion.span></AnimatePresence></h2>
              <p className="truncate text-white/75"><Typed key={now?.event.id ?? 0} text={line} /></p>
            </div>
            {!open && <span aria-hidden className="flex items-center gap-1 max-lg:hidden">{STAGES.map(([name, Icon], k) => <i key={name} title={name} className="grid size-6 place-items-center rounded-md transition-colors duration-300" style={at === k ? { background: `color-mix(in srgb, ${tint} 30%, transparent)`, color: "#fff" } : { color: "rgb(255 255 255 / .45)" }}><Icon size={13} /></i>)}</span>}
            <p className="shrink-0 text-[12px] text-white/75 max-md:hidden"><Countdown state={state} invoices={invoices} short /></p>
            {state.paused && !stopped && work && <button onClick={start} aria-label="Run agent" className="flex min-h-8 shrink-0 items-center gap-1.5 rounded-md bg-white px-3 text-[12px] font-medium text-ink transition-transform active:scale-95"><Play size={13} fill="currentColor" />Run<span className="-ml-0.5 max-sm:hidden">agent</span></button>}
            <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? "Hide the agent's steps" : "Show the agent's steps"} className="-mr-1.5 grid size-9 shrink-0 place-items-center rounded-md text-white/75 transition-colors hover:bg-white/10 hover:text-white"><ChevronDown size={17} className={cn("transition-transform", open && "rotate-180")} /></button>
          </div>
        </div>
        <AnimatePresence initial={false}>{open && <motion.div key="body" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.32, ease: EASE }} className="relative overflow-hidden"><div className="grid border-t border-white/10 min-[1180px]:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]"><div className="relative min-w-0 px-5 py-5 min-[1180px]:self-center">
          <ol aria-label="Steps" className="grid grid-cols-5">{STAGES.map(([name, Icon], k) => { const lit = at === k; return (
            <li key={name} aria-current={lit ? "step" : undefined} className="relative flex flex-col items-center gap-1.5">
              {k > 0 && <i aria-hidden className="absolute top-[18px] right-1/2 mr-[22px] h-px w-[calc(100%-44px)] overflow-visible bg-white/20">{lit && busy !== null && <b key={`${now?.event.id}-${k}`} className="beam absolute -top-px h-[3px] w-10 rounded-full" style={{ background: tint, boxShadow: `0 0 12px 1px ${tint}` }} />}</i>}
              <motion.span animate={{ scale: lit && busy !== null ? 1.12 : 1 }} transition={{ type: "spring", stiffness: 400, damping: 18 }} className="relative grid size-9 place-items-center rounded-[10px] border transition-colors duration-300" style={lit ? { borderColor: tint, background: `color-mix(in srgb, ${tint} 24%, var(--console))`, boxShadow: busy !== null ? `0 0 24px -4px ${tint}` : undefined } : { borderColor: "rgb(255 255 255 / .16)", background: "var(--console-node)" }}><Icon size={16} /></motion.span>
              <span className={cn("text-[12px] transition-colors", lit ? "text-white" : "text-white/65")}>{name}</span>
            </li>); })}</ol>
        </div>
        <div className="relative min-w-0 border-white/10 px-3 pb-3 max-[1180px]:border-t min-[1180px]:border-l sm:px-4 min-[1180px]:py-4">
          <p className="truncate px-2 py-2 text-[12px] text-white/75 min-[1180px]:pt-0"><Countdown state={state} invoices={invoices} /></p>
          {!events?.length ? <p className="px-2 text-[12px] text-white/65">{events ? "What the agent does will appear here." : "Loading"}</p> : (
            <ul><AnimatePresence initial={false} mode="popLayout">{events.slice(0, 3).map((e, k) => (
              <motion.li key={e.id} layout className={k === 2 ? "max-sm:hidden" : undefined} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.4, ease: EASE }}>
                <button onClick={() => e.invoice_no && openInvoice(e.invoice_no)} className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-white/8"><i aria-hidden className="size-1.5 -translate-y-px rounded-full" style={{ background: COLOUR[e.type] }} /><span className="min-w-0"><span className="block truncate font-medium">{e.customer ?? "Inbox"}</span><span className="block truncate text-[12px] text-white/70">{e.reason}</span></span><time className="text-[12px] text-white/65">{shortDay(e.sim_time)}</time></button>
              </motion.li>))}</AnimatePresence></ul>
          )}
        </div></div></motion.div>}</AnimatePresence>
      </motion.section>
      <AnimatePresence>{!here && (
        <motion.button onClick={() => scrollTo({ top: 0, behavior: "smooth" })} aria-label="Back to the agent" initial={{ opacity: 0, scale: 0.85 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.85 }} transition={{ type: "spring", stiffness: 380, damping: 30 }}
          className="agent-pill on-dark fixed z-20 flex h-9 max-w-[calc(100vw-32px)] items-center gap-2.5 rounded-full px-4 text-[12px] whitespace-nowrap text-white max-lg:top-16 max-lg:left-4 lg:bottom-4 lg:left-60">
          <i aria-hidden className={cn("size-2 rounded-full", on && "animate-pulse")} style={{ background: on ? (busy !== null ? tint : "#3fd39a") : "#ffbd73" }} /><span className="font-medium">{title}</span><span className="text-white/70 max-sm:hidden"><Countdown state={state} invoices={invoices} short /></span>
        </motion.button>)}</AnimatePresence>
    </>
  );
}
