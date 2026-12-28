"use client";
import { useMemo, useState } from "react";
import type { AppState, InvoiceRow } from "@/lib/types";
import { api, useAppState, useData, useSimNow } from "@/lib/data";
import { duration, plural, rs, shortDay } from "@/lib/format";
import { cn } from "@/lib/cn";
import { useToast } from "./actions";
import { DayPicker } from "./scheduler";
import { usePanel } from "./shell";
import { Sheet } from "./ui/sheet";

export const SUGGESTED = ["INV-101", "INV-103", "INV-104", "INV-118", "INV-136"];

export function StartPanel({ onStarted, only }: { onStarted?: () => void; only?: string }) {
  const { data } = useData<InvoiceRow[]>("invoices");
  const state = useAppState() as AppState | undefined;
  const waiting = useMemo(() => (data ?? []).filter((i) => i.status === "NOT_STARTED"), [data]);
  const [picked, setPicked] = useState<Set<string> | null>(only?.startsWith("INV") ? new Set([only]) : null);
  const [speed, setSpeed] = useState<number | null>(null), [busy, setBusy] = useState(false), [on, setOn] = useState("");
  const now = useSimNow(1000);
  const { done, failed } = useToast();
  const chosen = picked ?? new Set(SUGGESTED.filter((n) => waiting.some((i) => i.invoice_no === n)));
  const day = speed ?? state?.day_seconds ?? 20;
  const total = waiting.filter((i) => chosen.has(i.invoice_no)).reduce((s, i) => s + i.balance, 0);
  const toggle = (no: string) => { const n = new Set(chosen); if (n.has(no)) n.delete(no); else n.add(no); setPicked(n); };
  if (!data || !state) return null;
  if (!waiting.length) return <p className="text-mute">Every invoice has been started.</p>;
  const preset = (label: string, set: Set<string>) => <button type="button" className="link text-[13px]" onClick={() => setPicked(set)}>{label}</button>;
  async function start() {
    setBusy(true);
    try { if (on) { await api("schedule", { invoice_nos: [...chosen], on }); done(`${plural(chosen.size, "reminder")} scheduled for ${shortDay(on)}.`); } else { const r = await api<{ started: number }>("run/start", { invoice_nos: [...chosen], day_seconds: day }); done(`Chasing ${plural(r.started, "invoice")}. The first reminders are going out.`); } onStarted?.(); } catch (e) { failed(e); } finally { setBusy(false); }
  }
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1">{preset("Suggested five", new Set(SUGGESTED))}{preset("Every invoice", new Set(waiting.map((i) => i.invoice_no)))}{preset("None", new Set())}</div>
      <ul className="max-h-[42vh] divide-y overflow-y-auto rounded-lg border bg-card">
        {waiting.map((i) => (
          <li key={i.invoice_no}><label className={cn("grid cursor-pointer grid-cols-[1.25rem_4.5rem_1fr_auto] items-center gap-2.5 px-3 py-2 hover:bg-paper", chosen.has(i.invoice_no) && "bg-paper")}>
            <input type="checkbox" checked={chosen.has(i.invoice_no)} onChange={() => toggle(i.invoice_no)} className="size-4 accent-brand" /><span className="font-mono text-[13px]">{i.invoice_no}</span><span className="truncate">{i.customer}</span><span>{rs(i.balance)}</span>
          </label></li>
        ))}
      </ul>
      <h3 className="mt-4 mb-2 font-medium">When should the first reminder go out?</h3>
      {now > 0 && <DayPicker now={now} value={on} onChange={setOn} />}
      {!on && <label className="mt-4 flex flex-wrap items-center gap-2"><span className="font-medium">One day lasts</span>
        <select value={day} onChange={(e) => setSpeed(+e.target.value)} className="field">{[...new Set([10, 20, 60, 300, 86400, state.day_seconds])].sort((a, b) => a - b).map((s) => <option key={s} value={s}>{s === 86400 ? "a real day" : duration(s)}</option>)}</select>
      </label>}
      <p className="mt-3 max-w-[60ch] text-mute">
        {chosen.size ? <>{rs(total)} across {plural(chosen.size, "invoice")}. <b className="font-medium text-ink">{plural(chosen.size, "email")} {on ? shortDay(on) : "now"}</b>, and up to {chosen.size * 3} if nobody answers. The full playbook takes {duration(day * 11)}.{" "}
          {state.mail_mode === "gmail" ? <>These are <b className="font-medium text-ink">real emails</b>, sent only to {state.customer_inbox.replace("@", "+…@")}.</> : "Emails stay inside this app."}</> : "Choose at least one invoice."}
      </p>
      <button onClick={start} disabled={busy || !chosen.size} className="btn btn-primary mt-4 min-h-10 px-5">{on ? `Schedule for ${shortDay(on)}` : `Start chasing ${chosen.size ? plural(chosen.size, "invoice") : ""}`}</button>
    </div>
  );
}

export function StartSheet() {
  const { params, go } = usePanel();
  const v = params.get("start");
  const close = () => go({ start: null });
  return <Sheet open={!!v} onClose={close} title="Schedule follow-ups"><div className="p-5">{v && <StartPanel only={v} onStarted={close} />}</div></Sheet>;
}

/** Asks first, because nothing brings the old demo back. */
export function ResetSheet() {
  const { params, go } = usePanel();
  const { done, failed } = useToast();
  const [busy, setBusy] = useState(false);
  const close = () => go({ reset: null });
  async function reset() {
    setBusy(true);
    try { await api("run/reset", {}); done("Demo reset. Nothing has been sent."); go({ reset: null, case: null, plan: null }); } catch (e) { failed(e); } finally { setBusy(false); }
  }
  return (
    <Sheet open={!!params.get("reset")} onClose={close} title="Reset the demo">
      <div className="space-y-4 p-5"><p>This clears every email, reply, decision and log entry, and loads the 43 invoices again. It can’t be undone. Your accuracy results stay.</p>
        <div className="flex gap-2"><button disabled={busy} className="btn min-h-10 border-disputed text-disputed" onClick={reset}>Clear and start over</button><button className="btn min-h-10" onClick={close}>Keep everything</button></div></div>
    </Sheet>
  );
}
