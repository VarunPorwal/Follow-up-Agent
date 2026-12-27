"use client";
import { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import type { AppState, CaseDetail, CaseRow, InvoiceRow, ReplyItem } from "@/lib/types";
import { api, useData, useSimNow } from "@/lib/data";
import { cn } from "@/lib/cn";
import { plural, rs, shortDay } from "@/lib/format";
import { useToast } from "./actions";
import { CaseActions, CorrectReading } from "./case-actions";
import { Conversation, Marked, ReadingTrace } from "./conversation";
import { usePanel } from "./shell";
import { SUGGESTED } from "./start-panel";
import { Steps } from "./steps";
import { Sheet } from "./ui/sheet";

/** The one thing being asked. Everything else waits until someone wants it. */
const QUESTION: Record<string, string> = {
  paid: "Has this payment been received?", conflict: "The customer’s replies conflict. Has payment been received?", dispute: "Has this dispute been resolved?",
  promise_missed: "The promised date has passed. How should we proceed?", promise_moves: "The payment date has changed repeatedly. Accept the new date?", no_reply: "No reply to any reminder. How should we proceed?",
  no_commitment: "The customer has not given a payment date. How should we proceed?", stop_request: "The customer asked us to stop emailing. How should we proceed?", suspicious: "This reply looks suspicious. How should we proceed?",
  other_customer: "This reply names another customer’s invoice. How should we proceed?", unknown_sender: "This sender is not on file. How should we proceed?", unclear: "This reply needs your judgement. How should we proceed?",
  delivery: "The email was not delivered. How should we proceed?", send_unknown: "This email may not have been sent. Send it again?", late_reply: "The customer replied after this invoice was finished. Is any action needed?",
  unmatched: "Which invoice does this reply belong to?", new_contact: "The customer gave a new contact. Update it?", more_time: "The customer asked for more time. Agree a date?", invoice_copy: "The customer needs a document. Has it been sent?", question: "The customer asked a question. Has it been answered?",
};
const OUTCOME: Record<string, string> = {
  payment_received: "Payment recorded", not_received: "Marked not received", resume: "Chasing resumed", close: "Closed", set_promise: "Date agreed", update_contact: "Contact updated",
  retry: "Queued to send", handled: "Handled", ignore: "Ignored", choose_invoice: "Linked", corrected: "Reading corrected",
};

export function Fold({ label, children, onDesk, className }: { label: React.ReactNode; children: React.ReactNode; onDesk?: boolean; className?: string }) {
  const [open, set] = useState(false);
  return (
    <div className={className}>
      <button onClick={() => set(!open)} aria-expanded={open} className={cn("inline-flex min-h-9 items-center gap-1.5 rounded font-medium", onDesk ? "text-white/80 hover:text-white" : "text-petrol hover:underline")}>
        {label}<ChevronDown size={16} className={cn("transition-transform", open && "rotate-180")} />
      </button>
      {open && <div className="rise">{children}</div>}
    </div>
  );
}

/** Moves through the pile. The full list is one click away. */
export function Pile({ cases, at, pick }: { cases: CaseRow[]; at: number; pick: (id: number) => void }) {
  const [all, setAll] = useState(false);
  const arrow = "grid size-10 place-items-center rounded-full text-white hover:bg-white/12 disabled:opacity-30";
  return (
    <div className="flex items-center gap-1">
      <h1 className="mr-auto text-[15px] text-white/80"><span className="sr-only">Needs attention: </span><b className="font-semibold text-white">{at + 1}</b> of {plural(cases.length, "decision")}</h1>
      <button onClick={() => setAll(true)} className="min-h-10 rounded-full px-3.5 font-medium text-white/80 hover:bg-white/12 hover:text-white">See all</button>
      <button aria-label="Previous" disabled={at <= 0} onClick={() => pick(cases[at - 1].id)} className={arrow}><ChevronLeft size={20} /></button>
      <button aria-label="Next" disabled={at >= cases.length - 1} onClick={() => pick(cases[at + 1].id)} className={arrow}><ChevronRight size={20} /></button>
      <Sheet open={all} onClose={() => setAll(false)} title={`${plural(cases.length, "decision")} waiting`} description={`${rs(cases.reduce((s, c) => s + (c.invoice?.balance ?? 0), 0))} depends on them. Most urgent first.`}>
        <ul data-queue className="divide-y">
          {cases.map((c, k) => (
            <li key={c.id}><button onClick={() => { setAll(false); pick(c.id); }} aria-current={k === at || undefined} className={cn("grid w-full grid-cols-[1fr_auto] gap-x-3 px-5 py-3 text-left hover:bg-[#eef5f5] focus-visible:-outline-offset-2", k === at && "bg-marker/30")}>
              <b className="truncate font-semibold">{c.invoice?.customer ?? c.sender}</b><span className="font-medium">{c.invoice && rs(c.invoice.balance)}</span><span className="text-mute">{c.label}</span>
            </button></li>
          ))}
        </ul>
      </Sheet>
    </div>
  );
}

function Paper({ children, outcome, depth = 0 }: { children: React.ReactNode; outcome?: string | null; depth?: number }) {
  return (
    <div className={cn("relative", outcome && "leaving")}>
      {depth > 1 && <i aria-hidden className="absolute inset-x-5 top-3 -bottom-3 rounded-lg bg-white/25" />}
      {depth > 0 && <i aria-hidden className="absolute inset-x-2.5 top-2 -bottom-1.5 rounded-lg bg-white/50" />}
      <div className="sheet relative rounded-lg bg-white px-5 py-5 shadow-[0_18px_40px_rgb(3_30_34/.35)] sm:px-9 sm:py-8">
        {children}
        {outcome && <span aria-hidden className="outcome"><Check size={16} strokeWidth={2.5} />{outcome}</span>}
      </div>
    </div>
  );
}

export function Letter({ id, depth, outcome, onDone }: { id: number; depth: number; outcome: string | null; onDone: (word: string) => void }) {
  const { data: c, error } = useData<CaseDetail>(`cases/${id}`);
  const { openInvoice } = usePanel();
  if (!c) return <Paper><p className="min-h-48 text-mute">{error?.message ?? "Opening"}</p></Paper>;
  const inv = c.invoice;
  const said = c.conversation.findLast((m): m is ReplyItem => m.kind === "reply" && m.mail_kind !== "bounce" && (c.message_id === null || m.id === c.message_id));
  const letter = said && c.reasons.some((r) => r.message_id) ? said : null;
  const long = (letter?.clean_text.length ?? 0) > 200;
  const hints = [...new Set(c.reasons.flatMap((r) => r.hints))];
  const others = c.reasons.filter((r) => r.text !== c.text);
  const finish = (a: string) => onDone(OUTCOME[a] ?? "Done");
  return (
    <>
      <Paper outcome={outcome} depth={depth}>
        <header className="flex flex-wrap items-baseline justify-between gap-x-4">
          <h2 className="text-lg font-semibold tracking-tight">{inv?.customer ?? letter?.sender ?? "Unknown sender"}</h2>
          {inv && <button onClick={() => openInvoice(inv.invoice_no)} title={`Open ${inv.invoice_no}`} className="link text-lg tracking-tight">{rs(inv.balance)}</button>}
        </header>
        {letter
          ? <blockquote className={cn("mt-6 font-serif break-words whitespace-pre-wrap sm:mt-8", long ? "max-h-80 overflow-y-auto text-[17px] leading-relaxed" : "text-[21px] leading-normal sm:text-[26px] sm:leading-[1.42]")}><Marked text={letter.clean_text || "(no text)"} evidence={letter.reading?.evidence} /></blockquote>
          : <p className="mt-6 text-lg leading-snug sm:mt-8 sm:text-[21px]">{c.text}</p>}
        <p className="mt-6 text-mute sm:mt-8">{letter && inv ? `${inv.contact_name}, ${shortDay(letter.at)}` : letter ? shortDay(letter.at) : inv && `${inv.invoice_no}, ${plural(inv.days_overdue, "day")} late`}</p>
      </Paper>

      <div className={cn("mt-8 transition-opacity", outcome && "pointer-events-none opacity-0")}>
        <h3 className="text-xl font-semibold tracking-tight text-balance text-white sm:text-2xl">{QUESTION[c.code] ?? "What should happen?"}</h3>
        {hints[0] && <p className="mt-1.5 max-w-[60ch] text-white/80">{hints[0]}</p>}
        <div className="mt-4"><CaseActions c={c} onDone={finish} extra={inv && letter?.mail_kind === "reply" && inv.status !== "PAID" && inv.status !== "CLOSED" ? <CorrectReading invoice={inv} messageId={letter.id} onDone={() => finish("corrected")} /> : null} /></div>
        <Fold onDesk label="View details" className="mt-2">
          <div className="mt-2 space-y-4 rounded-lg bg-white p-5">
            <p><b className="font-semibold">{c.label}.</b> {c.text} <span className="text-mute">{c.suggestion}</span></p>
            {hints.slice(1).map((h) => <p key={h}>{h}</p>)}
            {others.map((r, i) => <p key={i} className="text-mute">{shortDay(r.at_sim)}: {r.text}</p>)}
            {letter && <ReadingTrace m={letter} />}
            {inv && <Steps invoice={inv} />}
            {c.conversation.length > 1 && <Fold label={`All ${c.conversation.length} emails`}><div className="mt-2"><Conversation items={c.conversation} /></div></Fold>}
          </div>
        </Fold>
      </div>
    </>
  );
}

const ANSWERS = [
  ["“We will pay on 30th December”", "Waits until that date, then asks you to check."], ["“2 of the 10 coils were damaged”", "Stops chasing and refers the dispute to you."],
  ["“Payment done, UTR HDFCN520…”", "Stops chasing and asks you to confirm receipt."], ["“Noted.”", "Continues, because no date was given."],
];

export function FirstRun({ state }: { state: AppState }) {
  const { data } = useData<InvoiceRow[]>("invoices");
  const { go } = usePanel();
  const { done, failed } = useToast();
  const [busy, setBusy] = useState(false);
  const first = data?.find((i) => i.invoice_no === SUGGESTED[0]);
  async function start() {
    setBusy(true);
    try { await api("run/start", { invoice_nos: SUGGESTED, day_seconds: state.day_seconds }); done("The first reminders are going out."); } catch (e) { failed(e); } finally { setBusy(false); }
  }
  return (
    <>
      <h1 className="text-4xl leading-[1.05] font-semibold tracking-tight text-balance text-white sm:text-[44px]">{rs(state.outstanding)} is overdue.</h1>
      <p className="mt-4 mb-8 text-[17px] text-white/80">The agent sends reminders and reads the replies. You make the decisions.</p>
      <Paper depth={2}>
        <p className="text-mute">To {first?.contact_name ?? "Rakesh Sharma"}, {first?.customer ?? "Sharma Traders"}</p>
        <p className="mt-5 font-serif text-[20px] leading-relaxed sm:text-[23px]">This is a friendly reminder that invoice {first?.invoice_no ?? "INV-101"}{first && <> for {rs(first.balance)}</>} is still outstanding. <mark className="marked marked-in">Could you please share the expected payment date?</mark></p>
      </Paper>
      <div className="mt-9 flex flex-wrap items-center gap-3">
        <button onClick={start} disabled={busy} className="btn btn-marker min-h-12 px-6 text-base">Start chasing 5 invoices</button>
        <button onClick={() => go({ start: "1" })} className="btn btn-desk min-h-12 px-5 text-base">Choose which ones</button>
      </div>
      <p className="mt-3 text-white/70">{state.mail_mode === "gmail" ? `Sends 5 real emails, only to ${state.customer_inbox.replace("@", "+…@")}.` : "Test mode. No email leaves this app."}</p>
      <Fold onDesk label="How replies are handled" className="mt-4">
        <dl className="mt-2 grid gap-x-10 gap-y-5 rounded-lg bg-white p-6 sm:grid-cols-2">{ANSWERS.map(([q, a]) => <div key={q}><dt className="font-serif text-[17px]"><mark className="marked">{q}</mark></dt><dd className="mt-0.5 text-mute">{a}</dd></div>)}</dl>
      </Fold>
    </>
  );
}

export function AllClear({ state }: { state: AppState }) {
  const { data } = useData<InvoiceRow[]>("invoices");
  const { openInvoice, openReply } = usePanel();
  const now = useSimNow(1000);
  const next = useMemo(() => (data ?? []).filter((i) => i.next.at).sort((a, b) => a.next.at!.localeCompare(b.next.at!)).slice(0, 6), [data]);
  const away = (at: string) => { const d = (Date.parse(at) - now) / 86400_000; return d < 0.05 ? "Now" : d < 1 ? `In ${Math.max(1, Math.round(d * 24))} h` : `In ${plural(Math.round(d), "day")}`; };
  const words = (i: InvoiceRow) => (i.next.text === "Payment promised" ? `${i.customer} promised to pay` : i.next.text === "Hand to a person" ? `${i.customer} needs a decision` : `${i.next.text} to ${i.customer}`);
  return (
    <>
      <div className="rounded-lg border border-white/25 px-6 py-14 text-center sm:py-20">
        <h1 className="text-3xl leading-tight font-semibold tracking-tight text-white sm:text-4xl">No decisions pending</h1>
        <p className="mt-4 text-[17px] text-white/80">{next[0] && now > 0 ? `Next: ${words(next[0])}, ${away(next[0].next.at!).toLowerCase()}.` : "Nothing else is scheduled."}{state.paused && " The clock is paused."}</p>
        {state.can_simulate && state.counts.NOT_STARTED + state.counts.PAID + state.counts.CLOSED < Object.values(state.counts).reduce((a, b) => a + b, 0) && <button className="btn btn-marker mt-7 min-h-11 px-5 text-base" onClick={() => openReply()}>Reply as a customer</button>}
      </div>
      {next.length > 1 && now > 0 && (
        <Fold onDesk label="Upcoming activity" className="mt-4">
          <ul className="mt-2 divide-y rounded-lg bg-white">{next.slice(1).map((i) => <li key={i.invoice_no}><button onClick={() => openInvoice(i.invoice_no)} className="grid w-full grid-cols-[6rem_1fr] gap-3 px-5 py-3 text-left hover:bg-[#eef5f5]"><span className="text-mute">{away(i.next.at!)}</span><span>{words(i)}</span></button></li>)}</ul>
        </Fold>
      )}
    </>
  );
}
