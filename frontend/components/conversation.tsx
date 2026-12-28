"use client";
import { Check as Tick, ChevronDown, Paperclip, X } from "lucide-react";
import type { EmailItem, Item, Reading, ReplyItem } from "@/lib/types";
import { cn } from "@/lib/cn";
import { dayAndTime, rs, shortDay } from "@/lib/format";

/** Marks the exact words the decision rests on. Always plain text, never HTML from the email. */
export function Marked({ text, evidence }: { text: string; evidence?: string | null }) {
  const squash = (s: string) => s.replace(/\s+/g, " ");
  if (!evidence) return <>{text}</>;
  const pattern = squash(evidence.trim()).split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const m = pattern ? new RegExp(pattern, "i").exec(text) : null;
  if (!m) return <>{text}</>;
  return <>{text.slice(0, m.index)}<mark className="marked">{m[0]}</mark>{text.slice(m.index + m[0].length)}</>;
}

export function readingSummary(r: Reading): string {
  if (!r.accepted || !r.intent) return r.error ? "Not read" : "Reading refused by the checks";
  const bits = [r.label ?? ""];
  if (r.sub_type) bits.push(r.sub_type);
  if (r.paid_amount) bits.push(rs(r.paid_amount));
  for (const i of r.instalments) bits.push(`${i.amount ? rs(i.amount) + " by " : "by "}${shortDay(i.due)}`);
  if (r.reference) bits.push(r.reference);
  return bits.join(", ");
}

const Row = ({ name, children, last }: { name: string; children: React.ReactNode; last?: boolean }) => (
  <li className="relative grid grid-cols-[6.5rem_1fr] gap-3 pb-3 pl-5">
    {!last && <i aria-hidden className="absolute top-3 bottom-[-4px] left-[4px] w-px bg-line" />}
    <i aria-hidden className="absolute top-[7px] left-0 size-[9px] rounded-full bg-brand" />
    <span className="font-medium">{name}</span><div className="min-w-0">{children}</div>
  </li>
);

/** How one reply travelled through the agent: what came in, what the model said, what code checked, what was decided. */
export function ReadingTrace({ m, open }: { m: ReplyItem; open?: boolean }) {
  const r = m.reading;
  const passed = r?.checks.filter((c) => c.ok).length ?? 0;
  const person = r?.model === "corrected by a person";
  return (
    <details open={open} className="group mt-3 rounded-md border bg-paper/60 text-[12px]">
      <summary className="flex list-none items-center gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
        <span className="font-medium">How the agent read this</span>
        {r && (!r.accepted || passed < r.checks.length) && <span className="font-medium text-disputed">Checks failed</span>}
        <ChevronDown size={15} className="ml-auto shrink-0 text-mute transition-transform group-open:rotate-180" />
      </summary>
      <ol className="border-t px-3 pt-3">
        <Row name="Arrived">{dayAndTime(m.at)} from {m.sender}{m.hidden_text && <b className="ml-1 font-medium text-disputed">Hidden text was removed.</b>}{m.truncated && " Only the first 6,000 characters were read."}</Row>
        <Row name="Matched">{m.match_method ? <>By {m.match_method}, to {m.invoice_nos.join(", ")}</> : "To nothing we sent"}</Row>
        {r && !person && r.model !== "unavailable" && (
          <>
            <Row name="Read">{r.proposed ? <>As {r.proposed.toLowerCase()} by {r.model}</> : `By ${r.model}, with no usable answer`}{r.latency_ms ? ` in ${(r.latency_ms / 1000).toFixed(1)} s` : ""}{r.attempts > 1 && ", on the second try"}{r.lessons.length > 0 && `. Used ${r.lessons.length} approved ${r.lessons.length === 1 ? "lesson" : "lessons"}`}</Row>
            <Row name="Checked">
              <ul className="space-y-1">{r.checks.map((c) => (
                <li key={c.name} className={cn("flex gap-1.5", !c.ok && "font-medium text-disputed")}>{c.ok ? <Tick size={14} className="mt-[3px] shrink-0 text-paid" aria-label="Passed" /> : <X size={14} className="mt-[3px] shrink-0" aria-label="Failed" />}<span><span className="text-mute">{c.name}.</span> {c.detail}</span></li>
              ))}</ul>
              {r.flags.length > 0 && <p className="mt-1.5 font-medium text-disputed">Flagged because it {r.flags.join(", and ")}.</p>}
            </Row>
          </>
        )}
        {person && <Row name="Corrected">A person chose this reading.</Row>}
        {r?.model === "unavailable" && <Row name="Read">{r.error}</Row>}
        {r?.accepted && r.intent && <Row name="Understood">{readingSummary(r)}</Row>}
        <Row name="Decided" last>{m.outcome}</Row>
      </ol>
    </details>
  );
}

function Email({ e, chat }: { e: EmailItem; chat?: boolean }) {
  const state = { SENT: "", PENDING: "Waiting to be sent", SENDING: "Sending now", UNKNOWN: "May not have gone out", FAILED: "Not delivered" }[e.status];
  return (
    <details open={chat} className={cn("group rounded-md border", chat ? "border-[#d5dcfb] bg-[#f4f6ff] sm:ml-10" : "bg-card")}>
      <summary className="flex list-none items-center gap-2.5 px-3.5 py-2.5 [&::-webkit-details-marker]:hidden">
        <i aria-hidden className={cn("size-[9px] shrink-0 rounded-full", chat ? "bg-brand" : "bg-ink")} />
        <span className="font-medium">{chat && (e.status === "SENT" ? "We sent: " : "Our email: ")}{e.step}{e.round > 1 && `, round ${e.round}`}</span>
        {state && <span className="font-medium text-hold">{state}</span>}
        <time className="ml-auto shrink-0 text-[12px] text-mute">{e.at && dayAndTime(e.at)}</time>
        <ChevronDown size={15} className="shrink-0 text-mute transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t px-3.5 py-3"><p className="mb-2 font-medium">{e.subject}<span className="block text-[12px] font-normal text-mute">To {e.to}</span></p><p className="max-w-[62ch] whitespace-pre-wrap">{e.body}</p></div>
    </details>
  );
}

function Reply({ m, chat, children }: { m: ReplyItem; chat?: boolean; children?: React.ReactNode }) {
  return (
    <article className={cn("rounded-md border bg-card px-3.5 py-3", chat && "sm:mr-10")}>
      <header className="flex items-center gap-2.5">
        <i aria-hidden className="h-[10px] w-[13px] shrink-0 rounded-[3px] rounded-bl-none border-[1.5px] border-ink bg-marker" />
        <span className="font-medium">{m.mail_kind === "bounce" ? "Delivery failure" : m.mail_kind === "auto" ? "Automatic reply" : "Customer reply"}</span>
        <time className="ml-auto text-[12px] text-mute">{dayAndTime(m.at)}</time>
      </header>
      <p className="mt-2 max-w-[62ch] leading-relaxed break-words whitespace-pre-wrap"><Marked text={m.clean_text || m.text || "(no text)"} evidence={m.reading?.evidence} /></p>
      {m.attachments.length > 0 && <p className="mt-2 flex items-center gap-1.5 text-[12px] text-mute"><Paperclip size={13} />Attachment not read: {m.attachments.join(", ")}</p>}
      {m.status === "NEW" ? <p className="mt-3 text-[12px] font-medium text-brand">Reading this now</p> : <ReadingTrace m={m} />}
      {children}
    </article>
  );
}

/** With `chat`, our emails are open on the right and the customer's replies sit on the left. */
export function Conversation({ items, footer, chat }: { items: Item[]; chat?: boolean; footer?: (m: ReplyItem) => React.ReactNode }) {
  if (!items.length) return <p className="text-mute">No emails yet.</p>;
  return <div className="space-y-2">{items.map((i) => (i.kind === "email" ? <Email key={`e${i.id}`} e={i} chat={chat} /> : <Reply key={`r${i.id}`} m={i} chat={chat}>{footer?.(i)}</Reply>))}</div>;
}
