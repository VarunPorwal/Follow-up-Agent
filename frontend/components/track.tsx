"use client";
import { useEffect, useRef } from "react";
import type { InvoiceRow, TrackItem } from "@/lib/types";
import { useSimClock, useSimNow } from "@/lib/data";
import { cn } from "@/lib/cn";
import { dayAndTime, isoDay } from "@/lib/format";
import { WITH_PERSON } from "./status";

const DAY_MS = 86400_000;
const T0 = Date.parse("2026-12-01T00:00:00+05:30");
const NOW_AT = 42; // the "now" line sits here, in % of the lane, and the days move past it

/** Keeps every lane inside it in step with the simulated clock. Only writes when something would visibly move. */
export function TrackClock({ day = 30, className, children }: { day?: number; className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const read = useSimClock();
  useEffect(() => {
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0, last = NaN, at = 0;
    const draw = (t: number) => {
      frame = requestAnimationFrame(draw);
      if (slow && t - at < 1000) return;
      const now = read();
      if (now < 1e9) return;
      const x = ((now - T0) / DAY_MS) * day;
      if (Math.abs(x - last) < 0.2) return;
      last = x; at = t;
      ref.current?.style.setProperty("--shift", `${-x}px`);
      ref.current?.style.setProperty("--phase", `${-(x % day)}px`);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [read, day]);
  return <div ref={ref} className={className} style={{ "--day": `${day}px` } as React.CSSProperties}>{children}</div>;
}

const world: React.CSSProperties = { transform: `translateX(calc(${NOW_AT}cqw + var(--shift, -9999px)))` };
const Grid = () => (
  <div aria-hidden className="lane-days absolute inset-y-0" style={{ left: `calc(${NOW_AT}% - var(--day) * 60)`, width: "calc(var(--day) * 120)", transform: "translateX(var(--phase, 0px))" }} />
);

export function TrackAxis({ day = 30 }: { day?: number }) {
  const now = useSimNow(500);
  const today = Math.floor((now - T0) / DAY_MS);
  return (
    <div className="lane h-7 [container-type:inline-size]" aria-hidden>
      <div className="lane-world" style={world}>
        {now > 0 && Array.from({ length: 60 }, (_, k) => today - 24 + k).filter((n) => (n + 35) % 2 === 0 || day > 40).map((n) => {
          const d = isoDay(T0 + n * DAY_MS + DAY_MS / 2), num = +d.slice(8), first = num <= (day > 40 ? 1 : 2);
          return <span key={n} className={cn("absolute top-1.5 -translate-x-1/2 text-xs", n === today ? "font-semibold text-ink" : "text-mute")} style={{ left: (n + 0.5) * day }}>{num}{first && <b className="ml-0.5 font-medium">{["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+d.slice(5, 7) - 1]}</b>}</span>;
        })}
      </div>
    </div>
  );
}

const x = (iso: string, day: number) => ((Date.parse(iso) - T0) / DAY_MS) * day;

function Mark({ item, day }: { item: TrackItem; day: number }) {
  const base = "absolute -translate-x-1/2 -translate-y-1/2";
  const left = x(item.at, day);
  const title = `${item.label}, ${dayAndTime(item.at)}`;
  switch (item.kind) {
    case "sent": return <i title={title} className={cn(base, "top-1/2 size-[9px] rounded-full bg-ink ring-2 ring-card")} style={{ left }} />;
    case "planned": return <i title={title} className={cn(base, "top-1/2 size-[9px] rounded-full border-[1.5px] border-chasing bg-card")} style={{ left }} />;
    case "end": return <i title={title} className={cn(base, "top-1/2 h-3 w-[3px] rounded-sm bg-silent")} style={{ left }} />;
    case "reply": return <i title={title} className={cn(base, "top-[24%] h-[10px] w-[13px] rounded-[3px] rounded-bl-none border-[1.5px] border-ink bg-marker")} style={{ left }} />;
    case "person": return <i title={title} className={cn(base, "top-[77%] size-[9px] rounded-[2px] bg-petrol")} style={{ left }} />;
    case "flag": return <i title={title} className={cn(base, "top-[77%] size-[9px] rotate-45 rounded-[1px] bg-disputed")} style={{ left }} />;
    case "promise": {
      const c = item.state === "MISSED" ? "text-disputed" : "text-promised";
      return <svg role="presentation" className={cn("absolute top-1/2 -translate-y-1/2", c)} style={{ left: left - 1 }} width="13" height="26" viewBox="0 0 13 26"><title>{title}</title><path d="M1 1v24" stroke="currentColor" strokeWidth="1.8" /><path d="M1 1.5h11l-3 4 3 4H1z" fill={item.state === "ACTIVE" ? "currentColor" : item.state === "KEPT" ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.3" /></svg>;
    }
  }
}

export function Track({ invoice, day = 30, className }: { invoice: InvoiceRow; day?: number; className?: string }) {
  const t = invoice.track;
  const first = t.find((i) => i.kind === "sent" || i.kind === "reply");
  const end = t.filter((i) => i.kind === "end").at(-1);
  const promise = t.filter((i) => i.kind === "promise" && i.state === "ACTIVE").at(-1);
  const waitingOnPerson = WITH_PERSON.includes(invoice.status);
  const lastEvent = t.filter((i) => ["reply", "flag", "person"].includes(i.kind)).at(-1) ?? t.filter((i) => i.kind === "sent").at(-1);
  const finished = invoice.status === "PAID" || invoice.status === "CLOSED";
  const from = first ? x(first.at, day) : 0;
  const summary = t.length ? t.map((i) => `${i.label}, ${dayAndTime(i.at)}`).join(". ") : "Nothing has happened yet";
  return (
    <div role="img" aria-label={`Timeline of ${invoice.invoice_no}. ${summary}.`} className={cn("lane h-11 [container-type:inline-size]", className)}>
      <Grid />
      {first && (
        <div className="absolute inset-y-0 left-0 overflow-hidden" style={{ width: `${NOW_AT}%` }}>
          <div className="lane-world" style={{ ...world, transform: `translateX(calc(${NOW_AT}cqw + var(--shift, -9999px)))` }}>
            {waitingOnPerson && lastEvent && <i className={cn("absolute top-1/2 h-[18px] -translate-y-1/2 rounded-l-sm", { DISPUTED: "bg-disputed-soft", AWAITING_CONFIRMATION: "bg-awaiting-soft", ON_HOLD: "bg-hold-soft", NO_RESPONSE: "bg-silent-soft" }[invoice.status as string])} style={{ left: x(lastEvent.at, day), width: 9999 }} />}
            {promise && lastEvent && <i className="absolute top-1/2 h-[18px] -translate-y-1/2 bg-promised-soft" style={{ left: x(lastEvent.at, day), width: 9999 }} />}
            <i className="absolute top-1/2 h-[1.5px] -translate-y-1/2 bg-ink/70" style={{ left: from, width: finished && lastEvent ? Math.max(0, x(lastEvent.at, day) - from) : 9999 }} />
          </div>
        </div>
      )}
      {(end || promise) && (
        <div className="absolute inset-y-0 right-0 overflow-hidden" style={{ left: `${NOW_AT}%` }}>
          <div className="lane-world" style={{ transform: "translateX(var(--shift, -9999px))" }}>
            {end && <i className="absolute top-1/2 border-t-[1.5px] border-dashed border-chasing/60" style={{ left: from, width: x(end.at, day) - from }} />}
            {promise && lastEvent && <i className="absolute top-1/2 h-[18px] -translate-y-1/2 bg-promised-soft" style={{ left: x(lastEvent.at, day), width: Math.max(0, x(promise.at, day) - x(lastEvent.at, day)) }} />}
          </div>
        </div>
      )}
      <div className="lane-world" style={world}>{t.map((i, k) => <Mark key={`${i.kind}-${k}`} item={i} day={day} />)}</div>
      <NowLine />
    </div>
  );
}
export const NowLine = () => <i aria-hidden className="absolute inset-y-0 w-[2px] -translate-x-1/2 bg-petrol/85" style={{ left: `${NOW_AT}%` }} />;

export function TrackLegend() {
  const items: [React.ReactNode, string][] = [
    [<i key="a" className="inline-block size-[9px] rounded-full bg-ink" />, "Email sent"],
    [<i key="b" className="inline-block size-[9px] rounded-full border-[1.5px] border-chasing bg-card" />, "Email planned"],
    [<i key="c" className="inline-block h-[10px] w-[13px] rounded-[3px] rounded-bl-none border-[1.5px] border-ink bg-marker" />, "Customer reply"],
    [<svg key="d" className="inline-block text-promised" width="11" height="14" viewBox="0 0 13 17"><path d="M1 0v17" stroke="currentColor" strokeWidth="1.8" /><path d="M1 1h11l-3 4 3 4H1z" fill="currentColor" /></svg>, "Promised date"],
    [<i key="e" className="inline-block size-[8px] rotate-45 rounded-[1px] bg-disputed" />, "Handed to a person"],
    [<i key="f" className="inline-block size-[9px] rounded-[2px] bg-petrol" />, "Person acted"],
  ];
  return <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-mute">{items.map(([m, l]) => <li key={l} className="flex items-center gap-1.5">{m}{l}</li>)}</ul>;
}
