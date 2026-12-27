"use client";
import { ChevronDown } from "lucide-react";
import type { LogEvent } from "@/lib/types";
import { cn } from "@/lib/cn";
import { clockTime, isoDay, longDay } from "@/lib/format";
import { StatusChip } from "./status";

const ACTOR = { agent: "Agent", person: "Person", system: "System" } as const;

/** The decision log: what happened, the words it rests on, the rule that applied, and the change. */
export function EventList({ events, onInvoice }: { events: LogEvent[]; onInvoice?: (no: string) => void }) {
  const days: [string, LogEvent[]][] = [];
  for (const e of events) {
    const d = isoDay(Date.parse(e.sim_time));
    if (days.at(-1)?.[0] === d) days.at(-1)![1].push(e); else days.push([d, [e]]);
  }
  return (
    <div className="space-y-9">
      {days.map(([d, list]) => (
        <section key={d}>
          <h3 className="mb-2 text-lg font-semibold tracking-tight">{longDay(d)}</h3>
          <ol className="divide-y rounded-lg border bg-white px-4">
            {list.map((e) => (
              <li key={e.id}><Entry e={e} onInvoice={onInvoice} /></li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

/** One sentence each. Open an entry for the words it rests on, the rule and the change. */
function Entry({ e, onInvoice }: { e: LogEvent; onInvoice?: (no: string) => void }) {
  return (
    <details className="group">
      <summary className="grid list-none grid-cols-[3rem_1fr_auto] items-baseline gap-x-3 py-2.5 hover:bg-[#eef5f5] [&::-webkit-details-marker]:hidden">
        <time className="text-[13px] text-mute" title={`Real time ${clockTime(e.real_time)}`}>{clockTime(e.sim_time)}</time>
        <span className="min-w-0">{onInvoice && e.customer && <b className="font-medium">{e.customer}. </b>}<span className={cn(e.type === "email_skipped" && "text-mute")}>{e.reason}</span></span>
        <ChevronDown size={15} className="self-center text-mute opacity-40 transition-transform group-hover:opacity-100 group-open:rotate-180" />
      </summary>
      <dl className="mb-3 ml-[3.75rem] grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1.5 border-l-[3px] border-marker py-1 pl-4">
        {e.evidence && <><dt className="text-mute">They wrote</dt><dd className="font-serif text-[15px]"><mark className="marked">{e.evidence}</mark></dd></>}
        {e.understood && <><dt className="text-mute">Read as</dt><dd>{e.understood}</dd></>}
        {e.rule && <><dt className="text-mute">Rule</dt><dd>{e.rule}</dd></>}
        {e.after_code && e.before_code !== e.after_code && <><dt className="text-mute">Status</dt><dd className="flex flex-wrap items-center gap-1.5">{e.before_code && <StatusChip status={e.before_code} className="opacity-60" />}<span aria-label="to" className="text-mute">→</span><StatusChip status={e.after_code} /></dd></>}
        <dt className="text-mute">Done by</dt><dd>{ACTOR[e.actor]}</dd>
        {e.invoice_no && onInvoice && <><dt className="text-mute">Invoice</dt><dd><button onClick={() => onInvoice(e.invoice_no!)} className="link">{e.invoice_no}</button></dd></>}
      </dl>
    </details>
  );
}
