"use client";
import { useEffect, useMemo, useState } from "react";
import { CalendarClock, ChevronDown, Search, X } from "lucide-react";
import type { AppState, InvoiceRow } from "@/lib/types";
import { api, prefetch, useData, useSimNow } from "@/lib/data";
import { cn } from "@/lib/cn";
import { isoDay, plural, rs, shortDay } from "@/lib/format";
import { Avatar } from "./avatar";
import { useToast } from "./actions";
import { usePanel } from "./shell";

const DAY = 86400_000;
const DAYS: [string, number][] = [["Now", 0], ["Tomorrow", 1], ["In 3 days", 3], ["Next week", 7]];
export const canSchedule = (i: InvoiceRow) => i.status === "NOT_STARTED" || i.status === "CHASING";
const step = (i: InvoiceRow) => (i.status === "NOT_STARTED" ? "Reminder" : i.next.text === "Hand to a person" ? "Final notice" : i.next.text);

/** "Now", a quick day or any date in the next 60 days. An empty value means now. */
export function DayPicker({ now, value, onChange }: { now: number; value: string; onChange: (day: string) => void }) {
  const quick = DAYS.map(([label, n]) => [label, n ? isoDay(now + n * DAY) : ""] as const);
  const other = !quick.some(([, d]) => d === value);
  return (
    <div role="group" aria-label="When" className="grid grid-cols-2 gap-1.5">
      {quick.map(([label, d]) => (
        <button key={label} type="button" aria-pressed={d === value} onClick={() => onChange(d)} className={cn("chip", d === value && "chip-on")}>{label}{d && <span className="font-normal opacity-75">{shortDay(d)}</span>}</button>
      ))}
      <label className={cn("chip col-span-2", other && "chip-on")}>Another day<input type="date" aria-label="Another day" value={other ? value : ""} min={isoDay(now)} max={isoDay(now + 60 * DAY)} onChange={(e) => e.target.value && onChange(e.target.value)} className="min-w-0 bg-transparent font-normal outline-none" /></label>
    </div>
  );
}

/** Pick an invoice, pick a day, press the button. */
let wanted = false;
/** Brings the scheduler into view, ready to type in, now or as soon as the dashboard has loaded. */
export function showScheduler() {
  const box = document.getElementById("schedule");
  wanted = !box;
  box?.scrollIntoView({ behavior: "smooth", block: "start" });
  box?.querySelector("input")?.focus({ preventScroll: true });
}

export function Scheduler({ state, invoices }: { state: AppState; invoices: InvoiceRow[] }) {
  // Arriving from another page, the scheduler only exists once the data is in.
  useEffect(() => { if (!wanted) return; wanted = false; const t = setTimeout(showScheduler, 120); return () => clearTimeout(t); }, []);
  const { params, go } = usePanel();
  const now = useSimNow(1000);
  const { done, failed } = useToast();
  const [q, setQ] = useState(""), [looking, setLooking] = useState(false), [day, setDay] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const picked = invoices.find((i) => i.invoice_no === params.get("plan") && canSchedule(i));
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return invoices.filter((i) => canSchedule(i) && words.every((w) => `${i.invoice_no} ${i.customer} ${i.contact_name}`.toLowerCase().includes(w))).sort((a, b) => b.days_overdue - a.days_overdue);
  }, [invoices, q]);
  if (!now) return null;
  const on = day ?? isoDay(now + DAY);
  const write = () => picked && go({ invoice: picked.invoice_no, write: "1" });
  const pick = (no: string | null) => { setLooking(false); setQ(""); go({ plan: no }, true); };
  async function save() {
    if (!picked) return;
    setBusy(true);
    try {
      const r = await api<{ undo_id: number | null }>("schedule", { invoice_nos: [picked.invoice_no], on: on || null });
      done(`${step(picked)} to ${picked.customer} ${on ? `goes out ${shortDay(on)}` : "is going out now"}.`, r.undo_id);
      setDay(null); pick(null);
    } catch (e) { failed(e); } finally { setBusy(false); }
  }
  return (
    <section id="schedule" aria-labelledby="schedule-h" className="card scroll-mt-20">
      <h2 id="schedule-h" className="flex items-center gap-2.5 border-b px-4 py-3 font-semibold"><span className="grid size-7 place-items-center rounded-lg bg-chasing-soft text-brand"><CalendarClock size={16} strokeWidth={2.2} /></span>Schedule a follow-up</h2>
      <div className="space-y-3 p-4">
        {picked ? (
          <div className="flex items-start gap-2 rounded-md bg-paper py-2 pr-1.5 pl-3">
            <span className="min-w-0 flex-1"><b className="block truncate font-semibold">{picked.customer}</b><span className="text-[13px] text-mute">{picked.invoice_no}, {rs(picked.balance)}{picked.next.at && `. Now set for ${shortDay(picked.next.at)}`}</span></span>
            <button aria-label="Choose another invoice" onClick={() => pick(null)} className="grid size-8 shrink-0 place-items-center rounded-md text-mute hover:bg-white"><X size={16} /></button>
          </div>
        ) : (
          <div onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setLooking(false); }}>
            <label className="relative block"><span className="sr-only">Customer or invoice</span><Search size={16} className="absolute top-3 left-3 text-mute" />
              <input value={q} onFocus={() => setLooking(true)} onChange={(e) => { setQ(e.target.value); setLooking(true); }} onKeyDown={(e) => { if (e.key === "Enter" && found[0]) { e.preventDefault(); pick(found[0].invoice_no); } if (e.key === "Escape") setLooking(false); }} placeholder="Customer or invoice" className="field min-h-10 w-full pl-9" /></label>
            {looking && <ul className="rise mt-1.5 max-h-60 overflow-y-auto rounded-md border bg-white p-1">
              {found.map((i) => <li key={i.invoice_no}><button type="button" onClick={() => pick(i.invoice_no)} className="grid w-full grid-cols-[1fr_auto] gap-x-3 rounded-md px-2.5 py-1.5 text-left hover:bg-paper"><span className="truncate font-medium">{i.customer}</span><span>{rs(i.balance)}</span><span className="text-[13px] text-mute">{i.invoice_no}</span><span className="text-[13px] text-mute">{i.next.at ? `Set for ${shortDay(i.next.at)}` : `${plural(i.days_overdue, "day")} late`}</span></button></li>)}
              {!found.length && <li className="px-2.5 py-3 text-mute">No invoice to schedule matches that.</li>}
            </ul>}
          </div>
        )}
        <DayPicker now={now} value={on} onChange={setDay} />
        <button onClick={save} disabled={!picked || busy} className="btn btn-primary min-h-11 w-full text-[15px]">{!picked ? "Choose an invoice" : on ? `Schedule for ${shortDay(on)}` : "Send now"}</button>
        {picked && <button type="button" onClick={write} className="link block w-full text-center">Edit the email first</button>}
        {state.mail_mode === "gmail" && <p className="text-[13px] text-mute">Sends a real email to your test inbox.</p>}
      </div>
      <button onClick={() => go({ start: "1" })} className="min-h-11 w-full border-t px-4 text-left font-medium text-brand hover:underline">Schedule several at once</button>
    </section>
  );
}

/** What the agent will do next, with a way to change each one. */
export function Upcoming({ invoices }: { invoices: InvoiceRow[] }) {
  const { go, openInvoice } = usePanel();
  const [all, setAll] = useState(false);
  const list = invoices.filter((i) => i.next.at).sort((a, b) => a.next.at!.localeCompare(b.next.at!));
  const change = (no: string) => { go({ plan: no }, true); document.getElementById("schedule")?.scrollIntoView({ behavior: "smooth", block: "start" }); };
  return (
    <section aria-labelledby="next-h" className="card">
      <h2 id="next-h" className="border-b px-4 py-3 font-semibold">Coming up {list.length > 0 && <span className="font-normal text-mute">{list.length}</span>}</h2>
      {!list.length ? <p className="px-4 py-3 text-mute">Nothing is scheduled yet.</p> : (
        <ul className="divide-y">
          {(all ? list : list.slice(0, 4)).map((i) => (
            <li key={i.invoice_no} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 py-2.5 pr-2 pl-4 transition-colors last:rounded-b-[18px] hover:bg-[#fbf6ec]">
              <Avatar name={i.customer} />
              <button onPointerEnter={() => prefetch(`invoices/${i.invoice_no}`)} onClick={() => openInvoice(i.invoice_no)} className="min-w-0 text-left"><span className="block truncate font-medium">{i.customer}</span><span className="block truncate text-[13px] text-mute">{shortDay(i.next.at!)}, {i.status === "PROMISED" ? "promised to pay" : i.next.text === "Hand to a person" ? "comes to you if unanswered" : i.next.text.toLowerCase()}</span></button>
              {canSchedule(i) && <button onClick={() => change(i.invoice_no)} aria-label={`Change the day for ${i.customer}, ${i.invoice_no}`} className="min-h-9 rounded-md px-2.5 text-[13px] font-medium text-brand hover:bg-paper">Change</button>}
            </li>
          ))}
        </ul>
      )}
      {list.length > 4 && <button onClick={() => setAll(!all)} aria-expanded={all} className="flex min-h-11 w-full items-center gap-1.5 border-t px-4 font-medium text-brand hover:underline">{all ? "Show fewer" : `Show all ${list.length}`}<ChevronDown size={15} className={cn(all && "rotate-180")} /></button>}
    </section>
  );
}
