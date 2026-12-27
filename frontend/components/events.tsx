"use client";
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
    <div className="space-y-6">
      {days.map(([d, list]) => (
        <section key={d}>
          <h3 className="mb-1.5 font-semibold">{longDay(d)}</h3>
          <ol className="divide-y rounded-lg border bg-card">
            {list.map((e) => (
              <li key={e.id} className="grid grid-cols-[3.2rem_1fr] gap-x-3 px-3.5 py-2.5 sm:grid-cols-[3.2rem_3.8rem_1fr_auto]">
                <time className="pt-px font-mono text-[13px] text-mute" title={`Real time ${clockTime(e.real_time)}`}>{clockTime(e.sim_time)}</time>
                <span className={cn("text-[13px] leading-[21px] max-sm:hidden", e.actor === "person" ? "font-medium text-petrol" : "text-mute")}>{ACTOR[e.actor]}</span>
                <div className="min-w-0">
                  <p>{e.invoice_no && onInvoice && <button onClick={() => onInvoice(e.invoice_no!)} className="link mr-1.5">{e.invoice_no}<span className="sr-only">, {e.customer}</span></button>}<span className={cn(e.type === "email_skipped" && "text-mute")}>{e.reason}</span></p>
                  {(e.evidence || e.understood || e.rule) && (
                    <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 text-[13px] text-mute">
                      {e.evidence && <><dt>Read</dt><dd className="font-serif text-ink"><mark className="marked">{e.evidence}</mark></dd></>}
                      {e.understood && <><dt>As</dt><dd className="text-ink">{e.understood}</dd></>}
                      {e.rule && <><dt>Rule</dt><dd>{e.rule}</dd></>}
                    </dl>
                  )}
                </div>
                {e.after_code && e.before_code !== e.after_code && <div className="col-start-2 mt-1.5 flex items-center gap-1.5 self-start sm:col-start-4 sm:mt-0">{e.before_code && <StatusChip status={e.before_code} className="opacity-60" />}<span aria-label="to" className="text-mute">→</span><StatusChip status={e.after_code} /></div>}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
