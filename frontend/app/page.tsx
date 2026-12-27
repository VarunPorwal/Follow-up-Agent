"use client";
import { useEffect, useMemo, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import type { AppState, CaseDetail, CaseRow, InvoiceRow, ReplyItem } from "@/lib/types";
import { useData, useSimNow } from "@/lib/data";
import { cn } from "@/lib/cn";
import { fullDay, plural, rs, shortDay, waiting } from "@/lib/format";
import { typing } from "@/components/actions";
import { CaseActions, CorrectReading } from "@/components/case-actions";
import { Conversation, Marked, ReadingTrace } from "@/components/conversation";
import { usePanel } from "@/components/shell";
import { Reset, StartPanel } from "@/components/start-panel";
import { StatusChip } from "@/components/status";
import { Track, TrackAxis, TrackClock } from "@/components/track";

const GROUPS = [[1, "Decide first"], [2, "Then these"], [3, "When you have a minute"]] as const;

export default function Attention() {
  const { data: state } = useData<AppState>("state");
  const { data: cases, error } = useData<CaseRow[]>("cases");
  const { params, go } = usePanel();
  const wanted = Number(params.get("case")) || null;
  const current = cases?.find((c) => c.id === wanted) ?? null;
  const last = useRef(0);
  const index = current && cases ? cases.indexOf(current) : -1;
  if (index >= 0) last.current = index;
  const select = (id: number) => go({ case: String(id) }, true);
  // On a wide screen something is always selected. When a case is settled, the next one takes its place.
  const shown = current ?? (cases?.length ? cases[Math.min(last.current, cases.length - 1)] : null);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || !cases?.length || document.querySelector('[role="dialog"]')) return;
      const step = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
      if (!step || (e.key.startsWith("Arrow") && document.activeElement !== document.body && !document.activeElement?.closest("[data-queue]"))) return;
      e.preventDefault();
      const at = shown ? cases.findIndex((c) => c.id === shown.id) : -1;
      select(cases[Math.min(cases.length - 1, Math.max(0, at + step))].id);
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  if (!state || !cases) return <p className="py-10 text-mute">{error ? error.message : "Loading"}</p>;
  if (state.counts.NOT_STARTED === Object.values(state.counts).reduce((a, b) => a + b, 0)) return <FirstRun state={state} />;
  if (!cases.length) return <AllClear state={state} />;
  const money = cases.reduce((s, c) => s + (c.invoice?.balance ?? 0), 0);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 pt-5 lg:grid-cols-[23.5rem_minmax(0,1fr)]">
      <section aria-label="Cases" data-queue className={cn("lg:sticky lg:top-[4.4rem] lg:max-h-[calc(100dvh-5.4rem)] lg:overflow-y-auto lg:pr-1", current && "max-lg:hidden")}>
        <h1 className="text-xl font-semibold tracking-tight">{plural(cases.length, "decision")} waiting</h1>
        <p className="mb-3 text-mute">{rs(money)} depends on them.</p>
        {GROUPS.map(([p, title]) => {
          const list = cases.filter((c) => c.priority === p);
          return !!list.length && (
            <div key={p} className="mb-4">
              <h2 className="mb-1.5 text-[13px] font-medium text-mute">{title}</h2>
              <ul className="overflow-hidden rounded-lg border bg-card">{list.map((c) => <QueueItem key={c.id} c={c} on={shown?.id === c.id} pick={() => select(c.id)} />)}</ul>
            </div>
          );
        })}
        <p className="text-[13px] text-mute max-lg:hidden"><Key k="J" /> <Key k="K" /> move, <Key k="1" /> to <Key k="4" /> choose, <Key k="Z" /> undo</p>
      </section>
      <section aria-label="Case" className={cn("min-w-0", !current && "max-lg:hidden")}>
        <button onClick={() => go({ case: null }, true)} className="btn mb-3 lg:hidden"><ArrowLeft size={15} />All cases</button>
        {shown && <CaseView key={shown.id} id={shown.id} onDone={() => go({ case: null }, true)} />}
      </section>
    </div>
  );
}
const Key = ({ k }: { k: string }) => <kbd className="rounded border bg-card px-1.5 font-mono text-xs text-ink">{k}</kbd>;

function QueueItem({ c, on, pick }: { c: CaseRow; on: boolean; pick: () => void }) {
  return (
    <li className="border-b last:border-b-0">
      <button onClick={pick} aria-current={on || undefined} className={cn("relative block w-full px-3.5 py-2.5 text-left transition-colors focus-visible:-outline-offset-2", on ? "bg-[#e4eff1]" : "hover:bg-paper")}>
        <span className="flex items-baseline gap-2"><b className="truncate font-semibold">{c.invoice?.customer ?? c.sender}</b><span className="ml-auto shrink-0 font-medium">{c.invoice && rs(c.invoice.balance)}</span></span>
        <span className="flex items-baseline gap-2 text-[13px]"><span className={cn("font-medium", c.priority === 1 ? "text-disputed" : c.priority === 2 ? "text-hold" : "text-mute")}>{c.label}</span>{c.extra > 0 && <span className="text-mute">and {c.extra} more</span>}<span className="ml-auto shrink-0 text-mute">{waiting(c.waiting_seconds)}</span></span>
        {c.quote && <span className="mt-0.5 block truncate font-serif text-[13px] text-mute">“{c.quote}”</span>}
      </button>
    </li>
  );
}

function CaseView({ id, onDone }: { id: number; onDone: () => void }) {
  const { data: c, error } = useData<CaseDetail>(`cases/${id}`);
  const { openInvoice } = usePanel();
  if (!c) return <p className="text-mute">{error?.message ?? "Loading"}</p>;
  const inv = c.invoice;
  const said = c.conversation.findLast((m): m is ReplyItem => m.kind === "reply" && m.mail_kind !== "bounce" && (c.message_id === null || m.id === c.message_id));
  const relevant = said && c.reasons.some((r) => r.message_id) ? said : null;
  const hints = [...new Set(c.reasons.flatMap((r) => r.hints))];
  const others = c.reasons.filter((r) => r.text !== c.text);
  return (
    <div className="rise space-y-5">
      <header>
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-xl font-semibold tracking-tight">{inv?.customer ?? "Unknown customer"}</h2>
          {inv && <button onClick={() => openInvoice(inv.invoice_no)} className="link font-mono text-[13px]">{inv.invoice_no}</button>}
          {inv && <StatusChip status={inv.status} className="self-center" />}
          {inv && <span className="ml-auto text-xl font-semibold tracking-tight">{rs(inv.balance)}</span>}
        </div>
        {inv && <p className="text-mute">{inv.contact_name}. Due {fullDay(inv.due_date)}, {plural(inv.days_overdue, "day")} late.{inv.received > 0 && ` ${rs(inv.received)} already received.`}</p>}
      </header>

      {relevant ? (
        <figure className="rounded-lg border bg-card px-5 pt-4 pb-4">
          <figcaption className="text-[13px] text-mute">{relevant.mail_kind === "auto" ? "Automatic reply" : inv ? `${inv.contact_name} wrote` : `${relevant.sender} wrote`}, {shortDay(relevant.at)}</figcaption>
          <blockquote className={cn("mt-1.5 max-w-[46ch] font-serif leading-[1.45] break-words whitespace-pre-wrap", relevant.clean_text.length > 260 ? "max-h-72 max-w-[62ch] overflow-y-auto text-base" : "text-[22px]")}><Marked text={relevant.clean_text || "(no text)"} evidence={relevant.reading?.evidence} /></blockquote>
          <ReadingTrace m={relevant} />
        </figure>
      ) : <p className="rounded-lg border bg-card px-5 py-4 text-base">{c.text}</p>}

      <div className="max-w-[68ch] space-y-1.5">
        <p><b className="font-semibold">{c.label}.</b> {relevant ? c.text : c.suggestion}</p>
        {relevant && <p className="text-mute">{c.suggestion}</p>}
        {hints.map((h) => <p key={h} className="border-l-[3px] border-marker pl-3">{h}</p>)}
        {others.map((r, i) => <p key={i} className="text-mute">{shortDay(r.at_sim)}: {r.text}</p>)}
      </div>

      <div>
        <h3 className="mb-2 font-semibold">What should happen?</h3>
        <CaseActions c={c} onDone={onDone} />
        {inv && relevant && relevant.mail_kind === "reply" && inv.status !== "PAID" && inv.status !== "CLOSED" && <div className="mt-2.5"><CorrectReading invoice={inv} messageId={relevant.id} onDone={onDone} /></div>}
      </div>

      {inv && <TrackClock day={46} className="rounded-lg border bg-card"><TrackAxis day={46} /><Track invoice={inv} day={46} className="h-14 border-t" /></TrackClock>}
      {c.conversation.length > 1 && <div><h3 className="mb-2 font-semibold">Full conversation</h3><Conversation items={c.conversation} /></div>}
    </div>
  );
}

const ANSWERS = [
  ["“We will pay on 30th December”", "Waits until that day has passed, then checks with you."], ["“2 of the 10 coils were damaged”", "Stops and brings you the dispute."],
  ["“Payment done, UTR HDFCN520…”", "Stops and asks you to confirm the money."], ["“Noted.”", "Carries on. A polite answer isn’t a payment date."],
];

function FirstRun({ state }: { state: AppState }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-14 gap-y-8 pt-8 lg:grid-cols-[minmax(0,1fr)_30rem] lg:pt-10">
      <div>
        <h1 className="max-w-[24ch] text-3xl leading-[1.12] sm:text-4xl font-semibold tracking-tight">{rs(state.outstanding)} is overdue. Choose who to chase.</h1>
        <p className="mt-4 max-w-[54ch] text-base text-mute">The agent sends the reminders and reads the answers. You only hear about the ones that need a decision.</p>
        <Preview />
        <dl className="mt-10 grid max-w-2xl gap-x-8 gap-y-4 border-t pt-6 sm:grid-cols-2">
          {ANSWERS.map(([said, does]) => <div key={said}><dt className="font-serif text-[17px]"><mark className="marked">{said}</mark></dt><dd className="mt-0.5 text-mute">{does}</dd></div>)}
        </dl>
      </div>
      <div><StartPanel /></div>
    </div>
  );
}

/** What a chase looks like, using the real playbook timing. */
function Preview() {
  const rows: [string, React.ReactNode][] = [
    ["Day 0", "Reminder"], ["Day 3", "Follow-up"], ["Day 7", "Final notice"], ["Day 11", "Still nothing? It comes to you"],
  ];
  return (
    <ol className="mt-10 grid max-w-2xl grid-cols-[3fr_4fr_4fr_minmax(5.5rem,auto)] max-sm:text-[13px]">
      {rows.map(([d, l], k) => (
        <li key={d} className="relative pt-7 pr-3">
          {k < 3 && <i aria-hidden className="absolute top-[7px] left-0 w-full border-t-[1.5px] border-dashed border-chasing/60" />}
          <i aria-hidden className={cn("absolute top-0 left-0 size-[15px]", k === 3 ? "rotate-45 rounded-[2px] bg-disputed" : k === 0 ? "rounded-full bg-ink" : "rounded-full border-2 border-chasing bg-paper")} />
          <b className="block font-semibold">{d}</b><span className="text-mute">{l}</span>
        </li>
      ))}
    </ol>
  );
}

function AllClear({ state }: { state: AppState }) {
  const { data } = useData<InvoiceRow[]>("invoices");
  const { openInvoice, go, openReply } = usePanel();
  const now = useSimNow(1000);
  const next = useMemo(() => (data ?? []).filter((i) => i.next.at).sort((a, b) => a.next.at!.localeCompare(b.next.at!)).slice(0, 6), [data]);
  const away = (at: string) => { const days = (Date.parse(at) - now) / 86400_000; return days < 0.05 ? "now" : days < 1 ? `in ${Math.max(1, Math.round(days * 24))} h` : `in ${plural(Math.round(days), "day")}`; };
  return (
    <div className="max-w-3xl pt-10">
      <h1 className="text-3xl font-semibold tracking-tight">Nothing needs you right now.</h1>
      <p className="mt-2 max-w-[56ch] text-base text-mute">The agent is chasing {plural(state.counts.CHASING, "invoice")} and waiting on {plural(state.counts.PROMISED, "promise")}. {state.paused && "The clock is paused, so nothing will become due."}</p>
      {!!next.length && now > 0 && (
        <><h2 className="mt-8 mb-2 font-semibold">What happens next</h2>
          <ul className="divide-y rounded-lg border bg-card">{next.map((i) => <li key={i.invoice_no}><button onClick={() => openInvoice(i.invoice_no)} className="grid w-full grid-cols-[5.5rem_1fr_auto] gap-3 px-3.5 py-2.5 text-left hover:bg-paper"><span className="font-medium text-petrol">{away(i.next.at!)}</span><span className="truncate">{i.next.text === "Payment promised" ? `${i.customer} promised to pay` : i.next.text === "Hand to a person" ? `${i.customer} comes to you` : `${i.next.text} to ${i.customer}`}</span><span className="text-mute">{shortDay(i.next.at!)}</span></button></li>)}</ul></>
      )}
      <div className="mt-6 flex flex-wrap gap-2"><button className="btn btn-primary" onClick={() => openReply()}>Reply as a customer</button>{state.counts.NOT_STARTED > 0 && <button className="btn" onClick={() => go({ start: "1" })}>Start chasing more</button>}</div>
      <Reset />
    </div>
  );
}
