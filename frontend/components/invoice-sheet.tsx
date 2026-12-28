"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Clock, Pencil } from "lucide-react";
import type { CaseDetail, InvoiceDetail } from "@/lib/types";
import { api, useData } from "@/lib/data";
import { fullDay, plural, rs, shortDay } from "@/lib/format";
import { cn } from "@/lib/cn";
import { AmountForm, CaseActions, CorrectReading, NoteForm } from "./case-actions";
import { EmailForm } from "./email-form";
import { Fold } from "./worklist";
import { Conversation } from "./conversation";
import { EventList } from "./events";
import { canSchedule } from "./scheduler";
import { usePanel } from "./shell";
import { StatusChip } from "./status";
import { Steps } from "./steps";
import { Sheet } from "./ui/sheet";
import { useToast } from "./actions";

/** One invoice's full story, reachable from anywhere through ?invoice=. */
export function InvoiceSheet() {
  const { params, go } = usePanel();
  const no = params.get("invoice");
  const [shown, setShown] = useState(no);
  useEffect(() => { if (no) setShown(no); }, [no]);
  const { data } = useData<InvoiceDetail>(no ? `invoices/${encodeURIComponent(no)}` : null);
  const i = data?.invoice.invoice_no === no ? data.invoice : undefined;
  return (
    <Sheet wide open={!!no} onClose={() => go({ invoice: null, write: null })} title={i ? `${i.customer}` : shown ?? ""} description={i ? `${i.invoice_no}, sent ${data!.invoice_date} to ${i.contact_name}` : undefined}>
      {i && data ? <Story key={i.invoice_no} d={data} /> : <p className="p-6 text-mute">Loading</p>}
    </Sheet>
  );
}

/** The open decision on this invoice, answered where the conversation is. */
function Decide({ id }: { id: number }) {
  const { data: c } = useData<CaseDetail>(`cases/${id}`);
  if (!c) return <p className="mt-4 min-h-24 text-mute">Loading the choices</p>;
  return <section aria-label="Your decision" className="mt-4 rounded-lg border border-[#f3d3ae] bg-[#fffaf4] p-4"><h3 className="font-semibold">{c.label}</h3><p className="mt-0.5 mb-3 text-mute">{c.text}</p><CaseActions c={c} onDone={() => {}} /></section>;
}

/** With `pick`, it is part of the Conversations page: decisions open here and other invoices replace it. */
export function Story({ d, pick }: { d: InvoiceDetail; pick?: (no: string) => void }) {
  const i = d.invoice;
  const { openInvoice, openReply, params } = usePanel();
  const router = useRouter();
  const { done, failed } = useToast();
  const [form, setForm] = useState<"paid" | "call" | "email" | "thread" | null>(params.get("write") && d.next_email ? "email" : null), [busy, setBusy] = useState(false), [more, setMore] = useState(false), [tab, setTab] = useState<"talk" | "log">("talk");
  const finished = i.status === "PAID" || i.status === "CLOSED";
  const send = (path: string, text: string) => async (body: object) => {
    setBusy(true);
    try { const r = await api<{ undo_id?: number }>(`invoices/${i.invoice_no}/${path}`, body); done(text, r.undo_id); setForm(null); } catch (e) { failed(e); } finally { setBusy(false); }
  };
  return (
    <div className="px-5 pt-4 pb-12">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[20px] font-semibold tracking-tight">{rs(i.balance)}</span><StatusChip status={i.status} className="self-center" />
        <span className="text-mute">due {fullDay(i.due_date)}, {plural(i.days_overdue, "day")} late</span>
      </div>
      {i.received > 0 && <p className="mt-0.5 text-mute">{rs(i.received)} of {rs(i.amount)} received.</p>}
      {i.closing_note && <p className="mt-1">Closed with the note: “{i.closing_note}”</p>}
      <p className="mt-2 text-mute">Next: <span className="text-ink">{i.next.text}{i.next.at && `, ${shortDay(i.next.at)}`}</span>{d.next_email?.custom && <span className="ml-2 rounded-full bg-awaiting-soft px-2.5 py-0.5 text-[12px] font-medium text-awaiting">Written by a person</span>}</p>
      {i.case && pick && <Decide key={i.case.id} id={i.case.id} />}
      <div className="mt-4 flex flex-wrap gap-2">
        {i.case && !pick && <button className="btn btn-primary" onClick={() => { location.assign(`/?case=${i.case!.id}`); }}>Decide: {i.case.label}</button>}
        {canSchedule(i) && <button className="btn btn-primary" onClick={() => router.push(`/?plan=${i.invoice_no}`)}>Schedule follow-up</button>}
        {d.next_email && <button className="btn" aria-expanded={form === "email"} onClick={() => setForm(form === "email" ? null : "email")}>Edit next email</button>}
        {d.conversation.some((c) => c.kind === "email") && <button className="btn" onClick={() => openReply(i.invoice_no)}>Reply as {i.contact_name.split(" ")[0]}</button>}
        <button className="btn" aria-expanded={more} onClick={() => { setMore(!more); setForm(null); }}>More<ChevronDown size={15} className={cn("transition-transform", more && "rotate-180")} /></button>
      </div>
      {more && <div className="rise mt-2 flex flex-wrap gap-2">
        {!finished && <button className="btn" aria-expanded={form === "paid"} onClick={() => setForm(form === "paid" ? null : "paid")}>Mark as paid</button>}
        <button className="btn" aria-expanded={form === "call"} onClick={() => setForm(form === "call" ? null : "call")}>Log a call</button>
      </div>}
      {form && form !== "thread" && <div className="rise mt-3 rounded-lg border bg-[#f8f8fb] p-3.5">{form === "email" ? d.next_email && <EmailForm email={d.next_email} busy={busy} submit={send("email", "Email saved.")} /> : form === "paid" ? <AmountForm invoice={i} busy={busy} submit={send("mark-paid", `${i.invoice_no}: payment recorded.`)} /> : <NoteForm busy={busy} label="Save the call" field="What was said?" submit={send("log-call", "Call logged.")} />}</div>}
      {d.siblings.length > 0 && (
        <Fold label={`${d.siblings.length} more from ${i.customer}`} className="mt-3"><div className="mt-1 flex flex-wrap items-center gap-2">{d.siblings.map((s) => <button key={s.invoice_no} onClick={() => (pick ?? openInvoice)(s.invoice_no)} className="flex items-center gap-1.5 rounded-md border bg-card py-1 pr-1 pl-2.5 hover:bg-paper"><span className="font-mono text-[12px]">{s.invoice_no}</span><StatusChip status={s.status} /></button>)}</div></Fold>
      )}
      {i.track.length > 0 && <Fold label="Timeline" className="mt-1"><div className="mt-1 max-w-md"><Steps invoice={i} /></div></Fold>}
      <div role="tablist" className="mt-6 mb-3 flex gap-5 border-b">
        {([["talk", "Conversation"], ["log", "Activity"]] as const).map(([v, l]) => <button key={v} role="tab" aria-selected={tab === v} onClick={() => setTab(v)} className={cn("-mb-px border-b-[3px] border-transparent pb-2 font-medium text-mute", tab === v && "border-brand text-ink")}>{l}</button>)}
      </div>
      {tab === "talk" ? <><Conversation chat items={d.conversation} footer={(m) => !finished && m.mail_kind === "reply" && m.status === "PROCESSED" && <div className="mt-2.5"><CorrectReading invoice={i} messageId={m.id} onDone={() => {}} /></div>} />
        {d.next_email && i.status === "CHASING" && (
          <section aria-label="Next email" className="mt-2 rounded-md border border-dashed border-[#a9b7f5] px-3.5 py-3 sm:ml-10">
            <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><Clock size={14} className="text-brand" /><h3 className="font-medium">Goes out {shortDay(d.next_email.at)}: {d.next_email.step}</h3><button className="btn ml-auto min-h-7.5 px-2.5" aria-expanded={form === "thread"} onClick={() => setForm(form === "thread" ? null : "thread")}><Pencil size={13} />{form === "thread" ? "Cancel" : "Edit message"}</button></header>
            {form === "thread" ? <div className="mt-3"><EmailForm email={d.next_email} busy={busy} submit={send("email", "Email saved.")} /></div> : <p className="mt-2 max-w-[62ch] whitespace-pre-wrap text-mute"><span className="mb-1 block font-medium text-ink">{d.next_email.subject}</span>{d.next_email.body}</p>}
          </section>
        )}
        {i.case && <p className="mt-3 text-mute sm:ml-10">The next email waits for your decision. If you choose to continue chasing, you can edit it before it goes out.</p>}</> : <EventList events={d.events} />}
    </div>
  );
}
