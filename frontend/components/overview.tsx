"use client";
import { useRouter } from "next/navigation";
import { CalendarPlus, ChartColumn, MessageSquareReply, Send } from "lucide-react";
import { motion } from "motion/react";
import type { AppState, InvoiceRow } from "@/lib/types";
import { cn } from "@/lib/cn";
import { plural, rs } from "@/lib/format";
import { DepthCard, EASE, Rolling } from "./motion";
import { showScheduler } from "./scheduler";
import { usePanel } from "./shell";
import { WITH_PERSON } from "./status";

/** What is owed, and who has the next move. */
export function BalanceCard({ state, invoices, waiting }: { state: AppState; invoices: InvoiceRow[]; waiting: number }) {
  const collected = invoices.reduce((s, i) => s + i.received, 0), running = state.counts.CHASING + state.counts.PROMISED;
  const pills: [string, number, boolean][] = [["to decide", waiting, true], ["being followed up", running, false], ["not started", state.counts.NOT_STARTED, false]];
  return (
    <DepthCard label="Balance" className="px-6 py-5 sm:px-7 sm:py-6">
      <p className="font-medium text-white/80">Outstanding</p>
      <p className="mt-0.5 text-[34px] leading-tight font-semibold sm:text-[42px]"><Rolling value={state.outstanding} format={rs} /></p>
      <p className="mt-1.5 flex flex-wrap items-center gap-2 text-white/80"><span className="rounded-md bg-[#0a7d56] px-2 py-0.5 font-semibold text-white"><Rolling value={collected} format={rs} /></span>collected from {plural(invoices.length, "invoice")}</p>
      <ul className="mt-5 flex flex-wrap gap-2">{pills.map(([name, n, on]) => <li key={name} className={cn("rounded-full px-3.5 py-1.5 font-medium", on ? "bg-white text-brand-deep" : "bg-white/14 text-white")}><b className="font-semibold">{n}</b> {name}</li>)}</ul>
    </DepthCard>
  );
}

export function QuickActions({ state }: { state: AppState }) {
  const { go, openReply } = usePanel();
  const router = useRouter();
  const list = [
    { name: "Schedule", Icon: CalendarPlus, tone: "bg-chasing-soft text-brand", run: showScheduler },
    { name: "Bulk start", Icon: Send, tone: "bg-[#def5ea] text-[#0a7d56]", run: () => go({ start: "1" }) },
    ...(state.can_simulate ? [{ name: "Test a reply", Icon: MessageSquareReply, tone: "bg-[#ffeedd] text-[#c4560a]", run: () => openReply() }] : []),
    ...(state.has_evals ? [{ name: "Accuracy", Icon: ChartColumn, tone: "bg-[#f1e8ff] text-[#7a35d6]", run: () => router.push("/evals") }] : []),
  ];
  return (
    <div className="grid auto-cols-fr grid-flow-col gap-2.5 sm:gap-4">
      {list.map(({ name, Icon, tone, run }) => <motion.button key={name} onClick={run} whileHover={{ y: -4 }} whileTap={{ scale: 0.97 }} transition={{ type: "spring", stiffness: 420, damping: 24 }} className="group/tile card flex flex-col items-center gap-2 px-1 py-3.5 text-[13px] font-medium sm:flex-row sm:justify-center sm:gap-3 sm:text-sm"><span className={cn("grid size-9 place-items-center rounded-xl shadow-[inset_0_1px_0_rgb(255_255_255/.8)] transition-transform duration-300 group-hover/tile:scale-110 group-hover/tile:-rotate-6", tone)}><Icon size={19} strokeWidth={2.2} /></span>{name}</motion.button>)}
    </div>
  );
}

/** Where the money sits. Shares are by amount. */
export function MoneySplit({ invoices }: { invoices: InvoiceRow[] }) {
  const sum = (f: (i: InvoiceRow) => boolean) => invoices.filter(f).reduce((s, i) => s + i.balance, 0);
  const parts = [
    { name: "To decide", v: sum((i) => WITH_PERSON.includes(i.status)), c: "#f5820b" }, { name: "Following up", v: sum((i) => i.status === "CHASING" || i.status === "PROMISED"), c: "#2f4dbd" },
    { name: "Collected", v: invoices.reduce((s, i) => s + i.received, 0), c: "#12a870" }, { name: "Not started", v: sum((i) => i.status === "NOT_STARTED"), c: "#d8cfbd" },
  ];
  const total = parts.reduce((s, p) => s + p.v, 0) || 1, R = 42, C = 2 * Math.PI * R;
  let from = 0;
  return (
    <section aria-labelledby="split-h" className="card p-4">
      <h2 id="split-h" className="font-semibold">Where the money is</h2>
      <div className="mt-3 flex items-center gap-5">
        <svg viewBox="0 0 108 108" className="size-27 shrink-0 -rotate-90" aria-hidden>
          {parts.filter((p) => p.v > 0).map((p) => { const len = (p.v / total) * C, at = from; from += len; return <motion.circle key={p.name} cx="54" cy="54" r={R} fill="none" stroke={p.c} strokeWidth="15" initial={{ strokeDasharray: `0 ${C}`, strokeDashoffset: 0 }} animate={{ strokeDasharray: `${Math.max(len - 2, 1)} ${C}`, strokeDashoffset: -at }} transition={{ duration: 0.9, delay: 0.25, ease: EASE }} />; })}
        </svg>
        <dl className="min-w-0 flex-1 space-y-1.5 text-[13px]">{parts.map((p) => <div key={p.name} title={rs(p.v)} className="flex items-center gap-2"><i aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: p.c }} /><dt className="truncate text-mute">{p.name}</dt><dd className="ml-auto font-semibold">{p.v > 0 && p.v / total < 0.01 ? "<1" : Math.round((p.v / total) * 100)}%</dd></div>)}</dl>
      </div>
    </section>
  );
}
