"use client";
import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { InvoiceDetail, PlannedEmail } from "@/lib/types";
import { api, useAppState, useData, useHoldClock, useSimNow } from "@/lib/data";
import { cn } from "@/lib/cn";
import { isoDay, shortDay } from "@/lib/format";
import { useToast } from "./actions";

const DAY = 86400_000;
const dayAfter = (day: string, n: number) => isoDay(Date.parse(day + "T12:00:00+05:30") + n * DAY);
const apart = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00+05:30") - Date.parse(a + "T12:00:00+05:30")) / DAY);
type Edit = { day?: string; subject?: string; body?: string };

/** Every follow-up still to go on one invoice: pick each day, change any message, save them together. */
export function PlanForm({ no, onDone }: { no: string; onDone: () => void }) {
  const { data } = useData<InvoiceDetail>(`invoices/${encodeURIComponent(no)}`);
  if (!data) return <p className="min-h-40 text-mute">Loading the follow-ups</p>;
  if (!data.plan.length) return <p className="text-mute">Every follow-up for this invoice has been sent.</p>;
  return <Form key={data.plan[0].number} d={data} onDone={onDone} />;
}

function Form({ d, onDone }: { d: InvoiceDetail; onDone: () => void }) {
  const now = useSimNow(1000);
  const { done, failed } = useToast();
  const { hold, release } = useHoldClock();
  const [plan] = useState<PlannedEmail[]>(d.plan);  // what is being edited doesn't change under the person
  const [edits, setEdits] = useState<Record<number, Edit>>({}), [open, setOpen] = useState<number | null>(null), [busy, setBusy] = useState(false);
  const real = useAppState()?.mail_mode === "gmail";
  if (!now) return null;
  const today = isoDay(now), waiting = d.invoice.status === "CHASING";
  const usual = plan.map((p) => isoDay(Date.parse(p.at)));
  // A day nobody touched keeps its distance from the email before it.
  const days: string[] = [];
  plan.forEach((p, k) => {
    const picked = edits[p.number]?.day;
    if (k === 0) days.push(picked ? (picked < today ? today : picked) : waiting && usual[0] > today ? usual[0] : today);
    else days.push(picked ?? dayAfter(days[k - 1], Math.max(1, apart(usual[k - 1], usual[k]))));
  });
  const wrong = days.findIndex((x, k) => k > 0 && x <= days[k - 1]);
  const set = (n: number, e: Edit) => { hold(); setEdits((all) => ({ ...all, [n]: { ...all[n], ...e } })); };
  const words = (p: PlannedEmail) => ({ subject: edits[p.number]?.subject ?? p.subject, body: edits[p.number]?.body ?? p.body });
  const empty = plan.some((p) => !words(p).subject.trim() || !words(p).body.trim());
  async function save() {
    setBusy(true);
    try {
      const r = await api<{ undo_id: number }>(`invoices/${d.invoice.invoice_no}/plan`, { steps: plan.map((p, k) => ({ step: p.number, on: k === 0 && days[0] === today ? null : days[k], ...words(p) })) });
      done(`${plan.length === 1 ? "Follow-up" : `${plan.length} follow-ups`} scheduled for ${d.invoice.customer}.`, r.undo_id);
      release();
      onDone();
    } catch (e) { failed(e); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <ol className="divide-y overflow-hidden rounded-lg border">{plan.map((p, k) => (
        <Step key={p.number} p={p} day={days[k]} min={k ? dayAfter(days[k - 1], 1) : today} max={dayAfter(today, 60)} today={today} first={k === 0} wrong={wrong === k} words={words(p)} open={open === p.number}
          toggle={() => setOpen(open === p.number ? null : p.number)} set={(e) => set(p.number, e)} />
      ))}</ol>
      {wrong > 0 && <p role="alert" className="mt-2 text-[12px] text-disputed">{plan[wrong].step} must be after {shortDay(days[wrong - 1])}.</p>}
      <button disabled={busy || wrong > 0 || empty} className="btn btn-primary mt-4 min-h-11 w-full px-6 text-[14px] sm:w-auto">{plan.length === 1 ? (days[0] === today ? "Send now" : `Schedule for ${shortDay(days[0])}`) : days[0] === today ? `Send the first now, schedule ${plan.length - 1}` : `Schedule ${plan.length} follow-ups`}</button>
      <p className="mt-2 text-[12px] text-mute">A reply stops the ones that are left.{real && " Sends real emails to your test inbox."}</p>
    </form>
  );
}

function Step({ p, day, min, max, today, first, wrong, words, open, toggle, set }: { p: PlannedEmail; day: string; min: string; max: string; today: string; first: boolean; wrong: boolean; words: { subject: string; body: string }; open: boolean; toggle: () => void; set: (e: Edit) => void }) {
  const id = useId();
  const changed = words.subject !== p.usual.subject || words.body !== p.usual.body;
  return (
    <li className="grid gap-x-5 gap-y-1 px-4 py-3.5 sm:grid-cols-[15rem_minmax(0,1fr)]">
      <div>
      <div className="flex items-center gap-2"><span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-solid text-[11px] font-semibold text-on-solid">{p.number}</span><b className="font-semibold">{p.step}</b>
        {changed && <span className="rounded-full bg-awaiting-soft px-2 py-0.5 text-[11px] font-medium text-awaiting">Edited</span>}
        </div>
      <div className="mt-2 flex items-center gap-2">
        {first && <button type="button" aria-pressed={day === today} onClick={() => set({ day: today })} className={cn("chip min-h-9 px-3", day === today && "chip-on")}>Now</button>}
        <input type="date" required aria-label={`Day for the ${p.step.toLowerCase()}`} aria-invalid={wrong || undefined} value={day} min={min} max={max} onChange={(e) => e.target.value && set({ day: e.target.value })} className={cn("field min-h-9 min-w-0 flex-1", wrong && "border-disputed")} />
      </div>
      </div>
      <div className="min-w-0">
        <div className="flex items-start gap-2">{!open && <p className="min-w-0 flex-1 text-[12px]"><b className="block truncate font-medium">{words.subject}</b><span className="mt-0.5 line-clamp-2 text-mute">{words.body.split("\n").slice(1).join(" ").trim() || words.body}</span></p>}
        <button type="button" aria-expanded={open} onClick={toggle} aria-label={`${open ? "Close" : "Edit"} the ${p.step.toLowerCase()} message`} className="ml-auto flex min-h-6 shrink-0 items-center gap-1 rounded px-1 text-[12px] font-medium text-brand hover:underline">{open ? "Close" : "Edit message"}<ChevronDown size={14} className={cn("transition-transform", open && "rotate-180")} /></button></div>
      {open && <div className="rise space-y-2.5">
        <div><label htmlFor={id + "s"} className="mb-1 block text-[12px] font-medium">Subject</label><input id={id + "s"} maxLength={200} value={words.subject} onChange={(e) => set({ subject: e.target.value })} className="field w-full" /></div>
        <div><div className="mb-1 flex items-baseline justify-between gap-2"><label htmlFor={id + "b"} className="text-[12px] font-medium">Message</label>{changed && <button type="button" onClick={() => set({ ...p.usual })} className="link text-[12px]">Use the standard wording</button>}</div>
          <textarea id={id + "b"} maxLength={5000} rows={10} value={words.body} onChange={(e) => set({ body: e.target.value })} className="field block w-full leading-relaxed" /></div>
      </div>}
      </div>
    </li>
  );
}
