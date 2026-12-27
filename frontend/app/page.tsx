"use client";
import { useEffect } from "react";
import type { AppState, CaseRow, InvoiceRow } from "@/lib/types";
import { useData } from "@/lib/data";
import { cn } from "@/lib/cn";
import { plural, rs } from "@/lib/format";
import { typing } from "@/components/actions";
import { Scheduler, Upcoming } from "@/components/scheduler";
import { AllClear, FirstRun, grouped, Worklist } from "@/components/worklist";
import { usePanel } from "@/components/shell";

/** The day at a glance: what needs a person on the left, what the agent does next on the right. */
export default function Dashboard() {
  const { data: state } = useData<AppState>("state");
  const { data: cases, error } = useData<CaseRow[]>("cases");
  const { data: invoices } = useData<InvoiceRow[]>("invoices");
  const { params, go } = usePanel();
  const openId = Number(params.get("case")) || null;
  const open = (id: number | null) => go({ case: id ? String(id) : null }, true);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || !cases?.length || document.querySelector('[role="dialog"], [role="menu"]')) return;
      const step = e.key === "j" ? 1 : e.key === "k" ? -1 : 0;
      if (!step) return;
      const order = grouped(cases).flatMap((g) => g.list), at = order.findIndex((c) => c.id === openId);
      const next = order[at < 0 ? 0 : at + step];
      if (next) { e.preventDefault(); open(next.id); }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  if (!state || !cases || !invoices) return <p className="pt-10 text-mute">{error ? error.message : "Loading"}</p>;
  const running = state.counts.CHASING + state.counts.PROMISED, fresh = state.counts.NOT_STARTED === invoices.length;
  const tiles: [string, string, string?][] = [
    ["Outstanding", rs(state.outstanding)], ["Needs your decision", String(cases.length)],
    ["Being followed up", String(running)], ["Collected", rs(invoices.reduce((s, i) => s + i.received, 0))],
  ];
  return (
    <div className="pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-[26px]">{fresh ? "Start with your overdue invoices" : cases.length ? `${plural(cases.length, "invoice")} ${cases.length === 1 ? "needs" : "need"} your decision` : "You’re up to date"}</h1>
        <a href="#schedule" className="btn btn-primary min-h-10 xl:hidden">Schedule a follow-up</a>
      </div>
      <dl className="card mt-5 grid grid-cols-2 gap-px overflow-hidden bg-line lg:grid-cols-4">
        {tiles.map(([name, value, tone]) => <div key={name} className="bg-white px-5 py-4"><dt className="text-[13px] text-mute">{name}</dt><dd className={cn("mt-1 text-xl font-semibold sm:text-[25px] sm:leading-8", tone)}>{value}</dd></div>)}
      </dl>
      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_19rem] min-[1400px]:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="min-w-0 space-y-5">{cases.length ? <Worklist cases={cases} openId={openId} open={open} /> : fresh ? <FirstRun state={state} /> : <AllClear state={state} />}</div>
        <aside className="grid gap-5 max-xl:md:grid-cols-2 max-xl:items-start"><Scheduler state={state} invoices={invoices} /><Upcoming invoices={invoices} /></aside>
      </div>
    </div>
  );
}
