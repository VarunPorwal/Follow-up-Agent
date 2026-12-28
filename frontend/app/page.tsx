"use client";
import { useEffect } from "react";
import type { AppState, CaseRow, InvoiceRow } from "@/lib/types";
import { useData } from "@/lib/data";
import { plural } from "@/lib/format";
import { typing } from "@/components/actions";
import { AgentConsole } from "@/components/agent";
import { Ahead, Numbers, PageHead } from "@/components/overview";
import { Reveal } from "@/components/motion";
import { Promised, Replies } from "@/components/replies";
import { Upcoming } from "@/components/scheduler";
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
  const fresh = state.counts.NOT_STARTED === invoices.length;
  return (
    <div className="pt-6 lg:pt-8">
      <PageHead state={state} title={fresh ? "Start with your overdue invoices" : cases.length ? `${plural(cases.length, "invoice")} ${cases.length === 1 ? "needs" : "need"} your decision` : "You’re up to date"} />
      <AgentConsole state={state} invoices={invoices} />
      <div className="grid items-start gap-4 sm:gap-5 xl:grid-cols-[minmax(0,1fr)_19rem] min-[1400px]:grid-cols-[minmax(0,1fr)_21rem]">
        <Reveal i={1} className="min-w-0"><div id="queue" className="scroll-mt-20">{cases.length ? <Worklist cases={cases} openId={openId} open={open} /> : fresh ? <FirstRun state={state} /> : <AllClear state={state} />}</div></Reveal>
        <aside className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-4 sm:gap-5 max-xl:md:grid-cols-2">{!fresh && <Reveal i={2}><Promised invoices={invoices} /></Reveal>}<Reveal i={2}><Upcoming invoices={invoices} /></Reveal></aside>
      </div>
      {!fresh && <div className="mt-4 grid items-start gap-4 sm:mt-5 sm:gap-5 xl:grid-cols-[minmax(0,1fr)_19rem] min-[1400px]:grid-cols-[minmax(0,1fr)_21rem]"><Reveal i={3} className="min-w-0"><Replies /></Reveal><Reveal i={3}><Ahead invoices={invoices} /></Reveal></div>}
      <div className="mt-4 sm:mt-5"><Numbers state={state} invoices={invoices} /></div>
    </div>
  );
}
