"use client";
import { useId, useState } from "react";
import type { NextEmail } from "@/lib/types";
import { useAppState, useHoldClock, useSimClock } from "@/lib/data";
import { cn } from "@/lib/cn";
import { isoDay, shortDay } from "@/lib/format";

/** The next email, ready to send as it is or to change. The day can be changed here too. */
export function EmailForm({ email, verb, busy, submit }: { email: NextEmail; verb?: string; busy: boolean; submit: (extra: { subject: string; body: string; send_on: string | null }) => void }) {
  const [subject, setSubject] = useState(email.subject), [body, setBody] = useState(email.body);
  const now = useSimClock()(), today = isoDay(now), planned = isoDay(Date.parse(email.at));
  const [day, setDay] = useState<string | null>(null);  // null keeps the planned day
  const { hold } = useHoldClock();
  const real = useAppState()?.mail_mode === "gmail";
  const id = useId();
  const on = day === null ? (planned > today ? planned : today) : day === "now" || day < today ? today : day;
  const changed = subject !== email.usual.subject || body !== email.usual.body;
  const when = on === today ? "send now" : `send on ${shortDay(on)}`;
  const chips: [string, string | null, boolean][] = [...(planned > today ? [[`As planned, ${shortDay(planned)}`, null, day === null] as [string, null, boolean]] : []), ["Now", "now", on === today]];
  return (
    <form onSubmit={(e) => { e.preventDefault(); submit({ subject, body, send_on: day === null && planned > today ? null : on }); }} className="space-y-3">
      <p className="flex flex-wrap items-baseline gap-x-2 text-[13px] text-mute"><b className="font-semibold text-ink">{email.step}</b><span className="min-w-0 break-all">to {email.to}</span></p>
      <div><label htmlFor={id + "s"} className="mb-1 block text-[13px] font-medium">Subject</label><input id={id + "s"} required maxLength={200} value={subject} onFocus={hold} onChange={(e) => setSubject(e.target.value)} className="field w-full" /></div>
      <div>
        <div className="mb-1 flex items-baseline justify-between gap-3"><label htmlFor={id + "b"} className="text-[13px] font-medium">Message</label>{changed && <button type="button" onClick={() => { setSubject(email.usual.subject); setBody(email.usual.body); }} className="link text-[13px]">Use the standard wording</button>}</div>
        <textarea id={id + "b"} autoFocus required maxLength={5000} rows={Math.min(14, Math.max(8, body.split("\n").length + 2))} value={body} onFocus={hold} onChange={(e) => setBody(e.target.value)} className="field block w-full leading-relaxed" />
      </div>
      <fieldset><legend className="mb-1 text-[13px] font-medium">When</legend>
        <div className="flex flex-wrap gap-2">
          {chips.map(([label, v, picked]) => <button key={label} type="button" aria-pressed={picked} onClick={() => setDay(v)} className={cn("chip", picked && "chip-on")}>{label}</button>)}
          <label className={cn("chip", day !== null && on !== today && "chip-on")}>Another day<input type="date" aria-label="Another day" value={day !== null && on !== today ? on : ""} min={today} max={isoDay(now + 60 * 86400_000)} onChange={(e) => e.target.value && setDay(e.target.value)} className="min-w-0 bg-transparent font-normal outline-none" /></label>
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><button disabled={busy || !subject.trim() || !body.trim()} className="btn btn-primary min-h-10 px-5">{verb ? `${verb} and ${when}` : when[0].toUpperCase() + when.slice(1)}</button><span className="text-[13px] text-mute">{real ? "A real email. " : ""}The clock waits while you write.</span></div>
    </form>
  );
}
