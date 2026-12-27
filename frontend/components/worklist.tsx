"use client";
import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { Action, AppState, CaseDetail, CaseRow, InvoiceRow, ReplyItem } from "@/lib/types";
import { api, useData, useSimNow } from "@/lib/data";
import { cn } from "@/lib/cn";
import { plural, rs, shortDay } from "@/lib/format";
import { useToast } from "./actions";
import { CaseActions, CorrectReading, useAct } from "./case-actions";
import { Conversation, Marked, ReadingTrace } from "./conversation";
import { usePanel } from "./shell";
import { SUGGESTED } from "./start-panel";
import { Steps } from "./steps";

/** The one thing being asked. Everything else waits until someone wants it. */
const QUESTION: Record<string, string> = {
  paid: "Has this payment been received?", conflict: "The customer’s replies conflict. Has payment been received?", dispute: "Has this dispute been resolved?",
  promise_missed: "The promised date has passed. How should we proceed?", promise_moves: "The payment date has changed repeatedly. Accept the new date?", no_reply: "No reply to any reminder. How should we proceed?",
  no_commitment: "The customer has not given a payment date. How should we proceed?", stop_request: "The customer asked us to stop emailing. How should we proceed?", suspicious: "This reply looks suspicious. How should we proceed?",
  other_customer: "This reply names another customer’s invoice. How should we proceed?", unknown_sender: "This sender is not on file. How should we proceed?", unclear: "This reply needs your judgement. How should we proceed?",
  delivery: "The email was not delivered. How should we proceed?", send_unknown: "This email may not have been sent. Send it again?", late_reply: "The customer replied after this invoice was finished. Is any action needed?",
  unmatched: "Which invoice does this reply belong to?", new_contact: "The customer gave a new contact. Update it?", more_time: "The customer asked for more time. Agree a date?", invoice_copy: "The customer needs a document. Has it been sent?", question: "The customer asked a question. Has it been answered?",
};
export function Fold({ label, children, className }: { label: React.ReactNode; children: React.ReactNode; className?: string }) {
  const [open, set] = useState(false);
  return (
    <div className={className}>
      <button onClick={() => set(!open)} aria-expanded={open} className="inline-flex min-h-9 items-center gap-1.5 rounded font-medium text-petrol hover:underline">{label}<ChevronDown size={16} className={cn("transition-transform", open && "rotate-180")} /></button>
      {open && <div className="rise">{children}</div>}
    </div>
  );
}

/** The same kind of decision sits together, so all the payments can be checked against one bank statement. */
const GROUPS: [string, string[]][] = [
  ["Confirm payment", ["paid", "conflict"]], ["Resolve a dispute", ["dispute"]], ["Payment date to settle", ["promise_missed", "promise_moves", "more_time"]], ["No answer from the customer", ["no_reply", "no_commitment"]],
  ["Email problems", ["delivery", "send_unknown"]], ["Customer requests", ["question", "invoice_copy", "new_contact", "stop_request"]], ["Check this message", []],
];
/** These need the whole message read first, so the row has no one-click answer. */
const READ_FIRST = ["stop_request", "suspicious", "other_customer", "unknown_sender", "unclear", "conflict", "unmatched", "question"];
export function grouped(cases: CaseRow[]) {
  const who = (c: CaseRow) => cases.findIndex((x) => x.invoice?.customer === c.invoice?.customer);  // one customer's invoices stay together
  const known = GROUPS.flatMap(([, codes]) => codes);
  return GROUPS.map(([name, codes]) => ({ name, list: cases.filter((c) => (codes.length ? codes.includes(c.code) : !known.includes(c.code))).sort((a, b) => who(a) - who(b)) })).filter((g) => g.list.length);
}

export function Worklist({ cases, state, openId, open }: { cases: CaseRow[]; state: AppState; openId: number | null; open: (id: number | null) => void }) {
  const [first, setFirst] = useState<string | null>(null);
  const groups = grouped(cases), order = groups.flatMap((g) => g.list);
  const running = state.counts.CHASING + state.counts.PROMISED;
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">{plural(cases.length, "invoice")} {cases.length === 1 ? "needs" : "need"} your decision</h1>
      <p className="mt-1.5 text-[15px] text-mute">{rs(cases.reduce((s, c) => s + (c.invoice?.balance ?? 0), 0))} waiting on you.{running > 0 && ` The agent is following up on ${running} more.`}</p>
      {groups.map((g) => (
        <section key={g.name} className="mt-6">
          <h2 className="mb-2 font-semibold">{g.name} <span className="font-normal text-mute">{g.list.length}</span></h2>
          <ul data-queue className="divide-y overflow-hidden rounded-lg border bg-white">
            {g.list.map((c) => (
              <Row key={c.id} c={c} open={openId === c.id} first={openId === c.id ? first : null}
                toggle={(action) => { setFirst(action ?? null); open(openId === c.id && !action ? null : c.id); }}
                onDone={() => { if (openId === c.id) { setFirst(null); open(order[order.indexOf(c) + 1]?.id ?? null); } }} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function Row({ c, open, first, toggle, onDone }: { c: CaseRow; open: boolean; first: string | null; toggle: (action?: string) => void; onDone: () => void }) {
  const { run, busy } = useAct(c, onDone);
  const choose = (a: Action) => (a.needs ? toggle(a.id) : void run(a));
  return (
    <li className={cn(open && "shadow-[inset_3px_0_0_var(--color-petrol)]")}>
      <div className="grid items-center gap-x-5 gap-y-3 px-4 py-3.5 max-md:grid-cols-[minmax(0,1fr)] sm:px-5 md:grid-cols-[minmax(0,1fr)_auto]">
        <button onClick={() => toggle()} aria-expanded={open} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 text-left">
          <span className="min-w-0">
            <span className="flex flex-wrap items-baseline gap-x-2.5"><b className="font-semibold">{c.invoice?.customer ?? c.sender ?? "Unknown sender"}</b>{c.invoice && <><span>{rs(c.invoice.balance)}</span><span className="text-[13px] text-mute">{c.invoice.invoice_no}</span></>}{!["paid", "dispute"].includes(c.code) && <span className="text-[13px] font-medium text-hold">{c.label}</span>}</span>
            {!open && <span className={cn("mt-0.5 block truncate", c.quote ? "font-serif text-[15px]" : "text-mute")}>{c.quote ? <mark className="marked">{c.quote}</mark> : c.text}</span>}
          </span>
          <ChevronDown size={17} className={cn("text-mute transition-transform", open && "rotate-180")} />
        </button>
        {!open && <div className="flex gap-2 max-md:[&>*]:flex-1">{READ_FIRST.includes(c.code) ? <button onClick={() => toggle()} className="btn min-h-10">Review</button> : c.actions.slice(0, 2).map((a, i) => <button key={a.id} title={a.effect} disabled={busy} onClick={() => choose(a)} className={cn("btn min-h-10", i === 0 && "btn-primary")}>{a.label.split(",")[0]}</button>)}</div>}
      </div>
      {open && <Detail key={first ?? ""} id={c.id} first={first} onDone={onDone} />}
    </li>
  );
}

/** The full message, what each answer does and, one step further, how the agent got here. */
function Detail({ id, first, onDone }: { id: number; first: string | null; onDone: () => void }) {
  const { data: c, error } = useData<CaseDetail>(`cases/${id}`);
  const { openInvoice } = usePanel();
  if (!c) return <p className="min-h-32 px-5 pb-5 text-mute">{error?.message ?? "Opening"}</p>;
  const inv = c.invoice;
  const said = c.conversation.findLast((m): m is ReplyItem => m.kind === "reply" && m.mail_kind !== "bounce" && (c.message_id === null || m.id === c.message_id));
  const letter = said && c.reasons.some((r) => r.message_id) ? said : null;
  const hints = [...new Set(c.reasons.flatMap((r) => r.hints))];
  const others = c.reasons.filter((r) => r.text !== c.text);
  return (
    <div className="rise px-4 pb-4 sm:px-5">
      {letter && <blockquote className="max-h-72 overflow-y-auto font-serif text-[17px] leading-relaxed break-words whitespace-pre-wrap"><Marked text={letter.clean_text || "(no text)"} evidence={letter.reading?.evidence} /></blockquote>}
      {!letter && <p className="text-[15px]">{c.text}</p>}
      <p className="mt-1.5 text-[13px] text-mute">{inv ? <>{letter && `${inv.contact_name}, ${shortDay(letter.at)}. `}<button onClick={() => openInvoice(inv.invoice_no)} className="link">{inv.invoice_no}</button>, {plural(inv.days_overdue, "day")} late</> : letter && `${letter.sender}, ${shortDay(letter.at)}`}</p>
      <h3 className="mt-5 text-base font-semibold">{QUESTION[c.code] ?? "What should happen?"}</h3>
      {hints[0] && <p className="mt-0.5 text-mute">{hints[0]}</p>}
      <div className="mt-3"><CaseActions c={c} first={first} onDone={onDone} extra={inv && letter?.mail_kind === "reply" && inv.status !== "PAID" && inv.status !== "CLOSED" ? <CorrectReading invoice={inv} messageId={letter.id} onDone={onDone} /> : null} /></div>
      <Fold label="Why the agent asked" className="mt-1">
        <div className="mt-1 space-y-4 rounded-md bg-paper p-4">
          <p>{c.text} <span className="text-mute">{c.suggestion}</span></p>
          {hints.slice(1).map((h) => <p key={h}>{h}</p>)}
          {others.map((r, i) => <p key={i} className="text-mute">{shortDay(r.at_sim)}: {r.text}</p>)}
          {letter && <ReadingTrace m={letter} />}
          {inv && <Steps invoice={inv} />}
          {c.conversation.length > 1 && <Fold label={`All ${c.conversation.length} emails`}><div className="mt-2"><Conversation items={c.conversation} /></div></Fold>}
        </div>
      </Fold>
    </div>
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
      <h1 className="text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">{rs(state.outstanding)} is overdue.</h1>
      <p className="mt-4 mb-8 text-[17px] text-mute">The agent sends reminders and reads the replies. You make the decisions.</p>
      <div className="rounded-lg border bg-white p-6 sm:p-8">
        <p className="text-mute">To {first?.contact_name ?? "Rakesh Sharma"}, {first?.customer ?? "Sharma Traders"}</p>
        <p className="mt-5 font-serif text-[20px] leading-relaxed sm:text-[23px]">This is a friendly reminder that invoice {first?.invoice_no ?? "INV-101"}{first && <> for {rs(first.balance)}</>} is still outstanding. <mark className="marked marked-in">Could you please share the expected payment date?</mark></p>
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button onClick={start} disabled={busy} className="btn btn-primary min-h-12 px-6 text-base">Start chasing 5 invoices</button>
        <button onClick={() => go({ start: "1" })} className="btn min-h-12 px-5 text-base">Choose which ones</button>
      </div>
      <p className="mt-3 text-mute">{state.mail_mode === "gmail" ? `Sends 5 real emails, only to ${state.customer_inbox.replace("@", "+…@")}.` : "Test mode. No email leaves this app."}</p>
      <Fold label="How replies are handled" className="mt-4">
        <dl className="mt-2 grid gap-x-10 gap-y-5 rounded-lg border bg-white p-6 sm:grid-cols-2">{ANSWERS.map(([q, a]) => <div key={q}><dt className="font-serif text-[17px]"><mark className="marked">{q}</mark></dt><dd className="mt-0.5 text-mute">{a}</dd></div>)}</dl>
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
      <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">Nothing needs your decision</h1>
      <p className="mt-1.5 text-[15px] text-mute">{next.length ? "The agent is following up. You\u2019ll see a reply here as soon as one needs you." : "Nothing else is scheduled."}{state.paused && " The clock is paused."}</p>
      {next.length > 0 && now > 0 && (
        <section className="mt-6 rounded-lg border bg-white">
          <h2 className="border-b px-5 py-3 font-semibold">Coming up</h2>
          <ul className="divide-y">{next.slice(0, 4).map((i) => <li key={i.invoice_no}><button onClick={() => openInvoice(i.invoice_no)} className="grid w-full grid-cols-[1fr_auto] gap-3 px-5 py-3 text-left hover:bg-paper"><span>{words(i)}</span><span className="text-mute">{away(i.next.at!)}</span></button></li>)}</ul>
        </section>
      )}
      {state.can_simulate && next.length > 0 && <button className="btn mt-5" onClick={() => openReply()}>Reply as a customer</button>}
    </>
  );
}
