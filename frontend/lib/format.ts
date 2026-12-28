export const inr = (n: number) => new Intl.NumberFormat("en-IN").format(n);
export const rs = (n: number) => `Rs ${inr(n)}`;
const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", ...o });
const day = f({ day: "numeric", month: "short" }), dayTime = f({ day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), full = f({ weekday: "short", day: "numeric", month: "short", year: "numeric" }),
  weekday = f({ weekday: "long", day: "numeric", month: "long" }), time = f({ hour: "2-digit", minute: "2-digit" });
const d = (v: string | number | Date) => new Date(typeof v === "string" && v.length === 10 ? v + "T12:00:00+05:30" : v);
export const shortDay = (v: string | number) => day.format(d(v));
export const dayAndTime = (v: string | number) => dayTime.format(d(v));
export const fullDay = (v: string | number) => full.format(d(v));
export const longDay = (v: string | number) => weekday.format(d(v));
export const clockTime = (v: string | number) => time.format(d(v));
/** YYYY-MM-DD in India, for date inputs. */
export const isoDay = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);

export function waiting(seconds: number) {
  if (seconds < 60) return "just now";
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d`;
}
export function duration(seconds: number) {
  if (seconds < 90) return `${Math.round(seconds)} seconds`;
  const m = seconds / 60;
  if (m < 90) return `${m < 10 ? +m.toFixed(1) : Math.round(m)} minutes`;
  const h = m / 60;
  return h < 48 ? `${Math.round(h)} hours` : `${Math.round(h / 24)} days`;
}
export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** What the agent is doing, in the same words wherever it is shown. */
export function agentStatus(s: { worker_alive: boolean; sending_paused: boolean; paused: boolean; attention: number; counts: Record<string, number> }): { text: string; on: boolean } {
  if (!s.worker_alive) return { text: "Not running", on: false };
  if (s.sending_paused) return { text: "Sending paused", on: false };
  if (!s.counts.CHASING && !s.counts.PROMISED && !s.attention) return { text: "Ready to start", on: !s.paused };
  return s.paused ? { text: "Clock paused", on: false } : { text: "Listening for replies", on: true };
}
