"use client";
import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Banknote, CalendarClock, Check, ChevronDown, Clock, MailX, MessageCircle, ShieldAlert, TriangleAlert } from "lucide-react";
import type { Action, AppState, CaseDetail, CaseRow, InvoiceRow, ReplyItem } from "@/lib/types";
import { api, prefetch, useData } from "@/lib/data";
import { cn } from "@/lib/cn";
import { plural, rs, shortDay } from "@/lib/format";
import { useToast } from "./actions";
import { EASE } from "./motion";
import { Avatar } from "./avatar";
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
      <button onClick={() => set(!open)} aria-expanded={open} className="inline-flex min-h-9 items-center gap-1.5 rounded font-medium text-brand hover:underline">{label}<ChevronDown size={16} className={cn("transition-transform", open && "rotate-180")} /></button>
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

const LOOK: Record<string, [typeof Check, string]> = {
  "Confirm payment": [Banknote, "bg-paid-soft text-paid"], "Resolve a dispute": [TriangleAlert, "bg-disputed-soft text-disputed"], "Payment date to settle": [CalendarClock, "bg-hold-soft text-hold"], "No answer from the customer": [Clock, "bg-silent-soft text-silent"],
  "Email problems": [MailX, "bg-disputed-soft text-disputed"], "Customer requests": [MessageCircle, "bg-chasing-soft text-chasing"], "Check this message": [ShieldAlert, "bg-awaiting-soft text-awaiting"],
};
const SHORT: Record<string, string> = { "Confirm payment": "Payments", "Resolve a dispute": "Disputes", "Payment date to settle": "Dates", "No answer from the customer": "No answer", "Email problems": "Email", "Customer requests": "Requests", "Check this message": "To check" };
/** The colour a case has in the work list, for use elsewhere. */
export const caseTone = (code: string) => LOOK[GROUPS.find(([, codes]) => codes.includes(code))?.[0] ?? "Check this message"][1];
function GroupHead({ name, n }: { name: string; n: number }) {
  const [Icon, tone] = LOOK[name];
  return <h2 className={cn("flex items-center gap-2 px-4 py-2 text-[12px] font-semibold min-[1400px]:px-5 bg-wash")}><span className={cn("grid size-5 place-items-center rounded-[6px]", tone)}><Icon size={12} strokeWidth={2.4} /></span>{name}<span className="font-normal text-mute">{n}</span></h2>;
}

/** An answered invoice slides out and the rest close up behind it. */
const LEAVE = { opacity: 0, x: 40, height: 0, overflow: "hidden" };

export function Worklist({ cases, openId, open }: { cases: CaseRow[]; openId: number | null; open: (id: number | null) => void }) {
  const [first, setFirst] = useState<string | null>(null);
  const [only, setOnly] = useState<string | null>(null);
  const every = grouped(cases), picked = every.some((g) => g.name === only) ? only : null;  // a kind that is finished gives way to all
  const groups = picked ? every.filter((g) => g.name === picked) : every, order = groups.flatMap((g) => g.list);
  const tab = (name: string | null, label: string, n: number) => <button key={label} aria-pressed={picked === name} onClick={() => { setOnly(name); open(null); }} className={cn("flex min-h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors", picked === name ? "bg-solid text-on-solid" : "text-mute hover:bg-paper hover:text-ink")}>{label}<span className={picked === name ? "text-on-solid/85" : ""}>{n}</span></button>;
  return (
    <section aria-label="Decisions" className="card overflow-hidden">
      {every.length > 1 && <div className="flex flex-wrap gap-1 border-b p-2.5 max-sm:flex-nowrap max-sm:overflow-x-auto">{tab(null, "All", cases.length)}{every.map((g) => tab(g.name, SHORT[g.name], g.list.length))}</div>}
      <AnimatePresence initial={false}>
      {groups.map((g) => (
        <motion.div key={g.name} exit={LEAVE} transition={{ duration: 0.3, ease: EASE }} className="border-b last:border-b-0">
          <GroupHead name={g.name} n={g.list.length} />
          <ul data-queue className="divide-y border-t">
            <AnimatePresence initial={false}>
            {g.list.map((c) => (
              <Row key={c.id} c={c} open={openId === c.id} first={openId === c.id ? first : null}
                toggle={(action) => { setFirst(action ?? null); open(openId === c.id && !action ? null : c.id); }}
                onDone={() => { if (openId === c.id) { setFirst(null); open(order[order.indexOf(c) + 1]?.id ?? null); } }} />
            ))}
            </AnimatePresence>
          </ul>
        </motion.div>
      ))}
      </AnimatePresence>
    </section>
  );
}

function Row({ c, open, first, toggle, onDone }: { c: CaseRow; open: boolean; first: string | null; toggle: (action?: string) => void; onDone: () => void }) {
  const { run, busy } = useAct(c, onDone);
  const choose = (a: Action) => (a.needs ? toggle(a.id) : void run(a));
  return (
    <motion.li onPointerEnter={() => prefetch(`cases/${c.id}`)} exit={LEAVE} transition={{ duration: 0.3, ease: EASE }} className={cn("group/row transition-colors", open ? "bg-card" : "hover:bg-wash")}>
      <div className="grid items-center gap-x-3 gap-y-3 px-4 py-2.5 max-md:grid-cols-[minmax(0,1fr)] min-[1400px]:gap-x-4 min-[1400px]:px-5 md:grid-cols-[minmax(0,1fr)_17.25rem]">
        <button onClick={() => toggle()} aria-expanded={open} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 text-left">
          <Avatar name={c.invoice?.customer ?? c.sender ?? "?"} />
          <span className="min-w-0">
            <span className="flex items-baseline gap-x-2"><b className="truncate font-semibold">{c.invoice?.customer ?? c.sender ?? "Unknown sender"}</b>{c.invoice && <span className="shrink-0 text-[12px] text-mute max-sm:hidden">{c.invoice.invoice_no}</span>}</span>
            {!open && <span className="mt-0.5 block truncate text-mute">{!["paid", "dispute"].includes(c.code) && <span className="font-medium text-hold">{c.label}. </span>}{c.quote ? <>&ldquo;{c.quote}&rdquo;</> : c.code === "promise_missed" ? null : c.text}</span>}
          </span>
          <span className="flex items-center gap-1.5 font-semibold">{c.invoice && rs(c.invoice.balance)}<ChevronDown size={16} className={cn("text-mute transition-transform", !open && "-rotate-90")} /></span>
        </button>
        {!open && <div className="flex gap-1 max-md:gap-2 max-md:[&>*]:flex-1 md:justify-end">{READ_FIRST.includes(c.code) ? <button onClick={() => toggle()} className="btn min-h-7.5 max-md:min-h-10">Review</button> : c.actions.slice(0, 2).map((a, i) => <button key={a.id} title={a.effect} disabled={busy} onClick={() => choose(a)} className={cn("btn min-h-7.5 px-2.5 max-md:min-h-10", i === 0 ? "group-hover/row:border-brand group-hover/row:bg-solid group-hover/row:text-on-solid hover:!bg-solid-deep" : "md:order-first md:border-transparent md:bg-transparent md:text-mute md:shadow-none md:hover:text-ink")}>{a.label.split(",")[0]}</button>)}</div>}
      </div>
      <AnimatePresence initial={false}>{open && <motion.div key="detail" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.28, ease: EASE }} className="overflow-hidden"><Detail key={first ?? ""} id={c.id} first={first} onDone={onDone} /></motion.div>}</AnimatePresence>
    </motion.li>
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
    <div className="rise px-4 pb-5 sm:pl-16 min-[1400px]:pr-5 min-[1400px]:pl-17">
      {letter && <blockquote className="max-h-72 overflow-y-auto text-[15px] leading-relaxed break-words whitespace-pre-wrap"><Marked text={letter.clean_text || "(no text)"} evidence={letter.reading?.evidence} /></blockquote>}
      {!letter && <p className="text-[14px]">{c.text}</p>}
      <p className="mt-1.5 text-[12px] text-mute">{inv ? <>{letter && `${inv.contact_name}, ${shortDay(letter.at)}. `}<button onClick={() => openInvoice(inv.invoice_no)} className="link">{inv.invoice_no}</button>, {plural(inv.days_overdue, "day")} late</> : letter && `${letter.sender}, ${shortDay(letter.at)}`}</p>
      <h3 className="mt-5 text-[14px] font-semibold">{QUESTION[c.code] ?? "What should happen?"}</h3>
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
      <div className="card"><div className="px-6 py-6 sm:px-8">
        <p className="text-mute">To {first?.contact_name ?? "Rakesh Sharma"}, {first?.customer ?? "Sharma Traders"}</p>
        <p className="mt-3 text-[16px] leading-relaxed sm:text-[17px]">This is a friendly reminder that invoice {first?.invoice_no ?? "INV-101"}{first && <> for {rs(first.balance)}</>} is still outstanding. <mark className="marked">Could you please share the expected payment date?</mark></p>
      </div></div>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button onClick={start} disabled={busy} className="btn btn-primary min-h-12 px-6 text-[14px]">Start chasing 5 invoices</button>
        <button onClick={() => go({ start: "1" })} className="btn min-h-12 px-5 text-[14px]">Choose others</button>
      </div>
      <p className="mt-3 text-mute">{state.mail_mode === "gmail" ? `Sends 5 real emails, only to ${state.customer_inbox.replace("@", "+…@")}.` : "Test mode. No email leaves this app."}</p>
      <Fold label="How replies are handled" className="mt-4">
        <dl className="mt-2 grid gap-x-10 gap-y-5 card p-6 sm:grid-cols-2">{ANSWERS.map(([q, a]) => <div key={q}><dt className="text-[15px]"><mark className="marked">{q}</mark></dt><dd className="mt-0.5 text-mute">{a}</dd></div>)}</dl>
      </Fold>
    </>
  );
}

export function AllClear({ state }: { state: AppState }) {
  const { openReply } = usePanel();
  const running = state.counts.CHASING + state.counts.PROMISED;
  return (
    <section className="card"><div className="px-6 py-12 text-center">
      <span className="mx-auto grid size-11 place-items-center rounded-full bg-paid-soft text-paid"><Check size={22} /></span>
      <h2 className="mt-3 text-[17px] font-semibold tracking-tight">Nothing needs your decision</h2>
      <p className="mx-auto mt-1 max-w-[44ch] text-mute">{running ? `The agent is following up on ${plural(running, "invoice")}. Replies that need you appear here.` : "Schedule a follow-up to start."}{state.paused && " The clock is paused."}</p>
      {state.can_simulate && running > 0 && <button className="btn mt-5" onClick={() => openReply()}>Reply as a customer</button>}
    </div></section>
  );
}
