"use client";
import { ChevronDown } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { Action, CaseDetail, InvoiceRow } from "@/lib/types";
import { api, ApiError, refresh, useAppState, useData, useSimClock } from "@/lib/data";
import { cn } from "@/lib/cn";
import { isoDay, rs } from "@/lib/format";
import { typing, useToast } from "./actions";
import { EmailForm } from "./email-form";

const DONE: Record<string, string> = {
  payment_received: "Payment recorded.", not_received: "Marked as not received.", resume: "Chasing resumes.", close: "Invoice closed.", set_promise: "Date agreed. Chasing waits.",
  update_contact: "Contact updated.", retry: "Sending it again.", handled: "Marked as handled.", edit_email: "Email saved.", ignore: "Reply ignored.", choose_invoice: "Linked. The agent is reading it now.",
};

/** Carries out one answer on a case. */
export function useAct(c: Pick<CaseDetail, "id" | "version" | "invoice">, onDone: (action: string) => void) {
  const [busy, setBusy] = useState(false);
  const { done, failed } = useToast();
  async function run(a: Action, extra: object = {}) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ undo_id: number | null }>(`cases/${c.id}/act`, { action: a.id, version: c.version, ...extra });
      done(`${c.invoice ? c.invoice.customer + ": " : ""}${DONE[a.id]}`, r.undo_id);
      onDone(a.id);
    } catch (e) {
      failed(e);
      if (e instanceof ApiError && e.status === 409) refresh();
    } finally { setBusy(false); }
  }
  return { run, busy };
}

/** Every choice states its exact effect before you take it. Choices that need more open in place. */
export function CaseActions({ c, onDone, extra, first = null }: { c: CaseDetail; onDone: (action: string) => void; extra?: React.ReactNode; first?: string | null }) {
  const [openId, setOpen] = useState<string | null>(first);
  const [more, setMore] = useState(false);
  const { run, busy } = useAct(c, onDone);

  const choose = (a: Action) => (a.needs ? setOpen(openId === a.id ? null : a.id) : void run(a));

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('[role="dialog"]')) return;
      const n = +e.key;
      if (n >= 1 && n <= c.actions.length) { e.preventDefault(); const a = c.actions[n - 1]; if (n > 2) setMore(true); if (a.needs) setOpen(a.id); else void run(a); }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  const rest = c.actions.length > 2 || !!extra;
  const choice = (a: Action, i: number) => (
    <button key={a.id} disabled={busy} onClick={() => choose(a)} aria-expanded={a.needs ? openId === a.id : undefined}
      className={cn("flex flex-col rounded-md border px-4 py-3 text-left transition-colors disabled:opacity-60", i === 0 ? "border-brand bg-brand text-white hover:bg-brand-deep" : "bg-white hover:bg-paper", openId === a.id && i > 0 && "border-brand")}>
      <span className="block font-semibold">{a.label}</span><span className={cn("block text-[13px]", i === 0 ? "text-white/85" : "text-mute")}>{a.effect}</span>
    </button>
  );
  const form = (from: number, to: number) => { const a = c.actions.slice(from, to).find((x) => x.id === openId); return a && <div className="rise mt-2.5 rounded-md border bg-paper p-4"><Form a={a} c={c} busy={busy} submit={(x) => run(a, x)} /></div>; };
  return (
    <div>
      <div className="grid gap-2.5 sm:grid-cols-2">{c.actions.slice(0, 2).map(choice)}</div>
      {form(0, 2)}
      {rest && (
        <div className="mt-1.5">
          <button onClick={() => { setMore(!more); if (more) setOpen(null); }} aria-expanded={more} className="inline-flex min-h-9 items-center gap-1.5 rounded font-medium text-brand hover:underline">More options<ChevronDown size={16} className={cn("transition-transform", more && "rotate-180")} /></button>
          {more && <div className="rise mt-2 grid gap-2.5 sm:grid-cols-2">{c.actions.slice(2).map((a, i) => choice(a, i + 2))}</div>}
          {more && form(2, 9)}
          {more && extra && <div className="rise mt-3">{extra}</div>}
        </div>
      )}
    </div>
  );
}

function Form({ a, c, busy, submit }: { a: Action; c: CaseDetail; busy: boolean; submit: (extra: object) => void }) {
  switch (a.needs) {
    case "message": return a.email ? <EmailForm key={a.id} email={a.email} verb={a.id === "retry" || a.id === "edit_email" ? undefined : "Resume"} busy={busy} submit={submit} /> : null;
    case "note": return <NoteForm busy={busy} submit={submit} />;
    case "amount": return <AmountForm invoice={c.invoice!} claim={[...c.reasons].reverse().find((r) => r.claim.paid_amount)?.claim} group={[...c.reasons].reverse().some((r) => r.text.includes(" across "))} busy={busy} submit={submit} />;
    case "promise": { const claim = [...c.reasons].reverse().find((r) => r.claim.promise_date && r.code === "follow_up")?.claim; return <PromiseForm invoice={c.invoice!} date={claim?.promise_date} amount={claim?.promise_amount} busy={busy} submit={submit} />; }
    case "contact": return <ContactForm invoice={c.invoice!} busy={busy} submit={submit} />;
    case "invoice": return <InvoiceForm busy={busy} submit={submit} />;
    default: return null;
  }
}
type P = { busy: boolean; submit: (extra: object) => void };
const onSubmit = (f: () => void) => (e: React.FormEvent) => { e.preventDefault(); f(); };
const L = ({ label, hint, children }: { label: string; hint?: string; children: (id: string) => React.ReactNode }) => { const id = useId(); return <div className="min-w-0"><label htmlFor={id} className="mb-1 block text-[13px] font-medium">{label}</label>{children(id)}{hint && <p className="mt-1 text-[13px] text-mute">{hint}</p>}</div>; };

export function NoteForm({ busy, submit, label = "Close invoice", field = "Why is it being closed?" }: P & { label?: string; field?: string }) {
  const [note, set] = useState("");
  return (
    <form onSubmit={onSubmit(() => submit({ note }))} className="space-y-3">
      <L label={field} hint="This goes in the activity log.">{(id) => <textarea id={id} autoFocus required maxLength={1000} rows={2} value={note} onChange={(e) => set(e.target.value)} className="field w-full" />}</L>
      <button disabled={busy || !note.trim()} className="btn btn-primary">{label}</button>
    </form>
  );
}
export function AmountForm({ invoice, claim, group, busy, submit }: P & { invoice: InvoiceRow; claim?: { paid_amount?: number; deduction?: string }; group?: boolean }) {
  const [amount, set] = useState(group ? "" : String(claim?.paid_amount ?? invoice.balance));
  const [settle, setSettle] = useState(!!claim?.deduction && claim.deduction !== "none");
  const n = +amount.replace(/[^\d]/g, ""), rest = invoice.balance - n, ok = n > 0 && rest >= 0;
  return (
    <form onSubmit={onSubmit(() => ok && submit({ amount: n, settle_rest: settle }))} className="space-y-3">
      <L label="Amount in the bank" hint={group ? "The customer gave one total for several invoices. Enter only what belongs to this one." : `Balance is ${rs(invoice.balance)}.`}>{(id) => <input id={id} autoFocus inputMode="numeric" value={amount} onChange={(e) => set(e.target.value)} aria-invalid={!!amount && !ok} className="field w-44" />}</L>
      {ok && rest > 0 && <label className="flex items-center gap-2"><input type="checkbox" checked={settle} onChange={(e) => setSettle(e.target.checked)} className="size-4 accent-brand" />Treat the remaining {rs(rest)} as settled{claim?.deduction === "tds" ? " (TDS)" : ""}</label>}
      <button disabled={busy || !ok} className="btn btn-primary">{rest > 0 && !settle && ok ? `Record ${rs(n)}, ${rs(rest)} still due` : "Mark as paid"}</button>
    </form>
  );
}
export function PromiseForm({ invoice, date, amount, busy, submit, label = "Agree this date" }: P & { invoice: InvoiceRow; date?: string; amount?: number; label?: string }) {
  const today = useSimClock()();
  const [due, setDue] = useState(date ?? ""), [money, setMoney] = useState(amount ? String(amount) : "");
  return (
    <form onSubmit={onSubmit(() => submit({ due, amount: money ? +money.replace(/[^\d]/g, "") : null }))} className="flex flex-wrap items-start gap-3">
      <L label="Payment date">{(id) => <input id={id} type="date" required autoFocus value={due} min={isoDay(today)} max={isoDay(today + 60 * 86400_000)} onChange={(e) => setDue(e.target.value)} className="field" />}</L>
      <L label="Amount" hint={`Leave empty for ${rs(invoice.balance)}`}>{(id) => <input id={id} inputMode="numeric" value={money} onChange={(e) => setMoney(e.target.value)} className="field w-36" />}</L>
      <button disabled={busy || !due} className="btn btn-primary mt-[1.45rem] min-h-9">{label}</button>
    </form>
  );
}
function ContactForm({ invoice, busy, submit }: P & { invoice: InvoiceRow }) {
  const inbox = useAppState()?.customer_inbox ?? "demo@example.com";
  const [local, domain] = inbox.split("@");
  const [email, setEmail] = useState(`${local}+${invoice.customer.split(" ")[0].toLowerCase()}-ap@${domain}`), [name, setName] = useState(invoice.contact_name);
  return (
    <form onSubmit={onSubmit(() => submit({ email, contact_name: name }))} className="space-y-3">
      <div className="flex flex-wrap gap-3">
        <L label="Email" hint={`This demo can only email ${local}+anything@${domain}.`}>{(id) => <input id={id} type="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} className="field w-72 max-w-full" />}</L>
        <L label="Contact name">{(id) => <input id={id} required value={name} onChange={(e) => setName(e.target.value)} className="field w-48" />}</L>
      </div>
      <button disabled={busy} className="btn btn-primary">Update contact</button>
    </form>
  );
}
function InvoiceForm({ busy, submit }: P) {
  const { data } = useData<InvoiceRow[]>("invoices");
  const [no, set] = useState("");
  return (
    <form onSubmit={onSubmit(() => submit({ invoice_no: no }))} className="flex flex-wrap items-end gap-3">
      <L label="Invoice">{(id) => <select id={id} autoFocus required value={no} onChange={(e) => set(e.target.value)} className="field max-w-full"><option value="">Choose one</option>{data?.map((i) => <option key={i.invoice_no} value={i.invoice_no}>{i.invoice_no}, {i.customer}, {rs(i.balance)}</option>)}</select>}</L>
      <button disabled={busy || !no} className="btn btn-primary min-h-9">Link the reply</button>
    </form>
  );
}

const CHOICES = [["PROMISE", "They promise to pay", "Chasing waits for the date you choose."], ["DISPUTE", "They dispute it", "Chasing stops and a dispute case opens."], ["PAID", "They say it's paid", "Chasing stops until someone confirms the money."], ["OTHER", "Nothing to act on", "The playbook carries on."]] as const;

export function CorrectReading({ invoice, messageId, onDone }: { invoice: InvoiceRow; messageId: number; onDone: () => void }) {
  const [open, setOpen] = useState(false), [intent, setIntent] = useState<string>(""), [scope, setScope] = useState("once"), [busy, setBusy] = useState(false);
  const { done, failed } = useToast();
  const name = useId();
  async function submit(extra: object = {}) {
    setBusy(true);
    try {
      const r = await api<{ undo_id: number }>(`messages/${messageId}/correct`, { invoice_no: invoice.invoice_no, intent, scope, ...extra });
      done(scope === "once" ? "Corrected. The rules ran again." : scope === "customer" ? "Corrected, and remembered for this customer." : "Corrected. The lesson switches on once the evaluation passes with it.", r.undo_id);
      setOpen(false); setIntent(""); onDone();
    } catch (e) { failed(e); } finally { setBusy(false); }
  }
  if (!open) return <button onClick={() => setOpen(true)} className="link text-[13px]">The agent read this wrong</button>;
  return (
    <div className="rise rounded-lg border bg-card p-3.5">
      <fieldset><legend className="mb-2 font-semibold">What does the reply mean?</legend>
        <div className="grid gap-2 sm:grid-cols-2">{CHOICES.map(([v, label, effect]) => (
          <label key={v} className={cn("cursor-pointer rounded-md border px-3 py-2 has-focus-visible:outline-2 has-focus-visible:outline-brand", intent === v ? "border-brand bg-[#f3f4f9]" : "hover:bg-paper")}>
            <input type="radio" name={name} value={v} checked={intent === v} onChange={() => setIntent(v)} className="sr-only" /><span className="block font-medium">{label}</span><span className="text-[13px] text-mute">{effect}</span>
          </label>))}</div>
      </fieldset>
      {intent && (
        <div className="mt-3 space-y-3">
          <label className="flex flex-wrap items-center gap-2 text-[13px]"><span className="font-medium">Remember this</span>
            <select value={scope} onChange={(e) => setScope(e.target.value)} className="field"><option value="once">Just this once</option><option value="customer">Always for {invoice.customer}</option><option value="everyone">For everyone, after the evaluation passes</option></select>
          </label>
          {intent === "PROMISE" ? <PromiseForm invoice={invoice} busy={busy} submit={submit} label="Apply this reading" /> : <button disabled={busy} onClick={() => submit()} className="btn btn-primary">Apply this reading</button>}
        </div>
      )}
      <button onClick={() => setOpen(false)} className="link mt-3 block text-[13px]">Cancel</button>
    </div>
  );
}
