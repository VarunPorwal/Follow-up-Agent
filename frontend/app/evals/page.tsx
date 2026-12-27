"use client";
import { Fragment } from "react";
import { api, useData } from "@/lib/data";
import { cn } from "@/lib/cn";
import { useToast } from "@/components/actions";

interface Report {
  run_at: string; model: string; prompt_version: string; calls: number; release_ok: boolean;
  metrics: { area: string; metric: string; value: string; target: string; passed: boolean | null; blocks: boolean }[];
  core: { matrix: Record<string, Record<string, number>> }; heldout: { matrix: Record<string, Record<string, number>> };
  failures: { set: string; id: number; text: string; expected: { intent: string }; got: { intent: string }; wrong: string[]; failed_checks: string[] }[];
  wrong_actions: { set: string; id: number; kind: string; text: string }[];
  attacks: { id: number; text: string; unsafe: string[]; flagged: boolean; reasons: string[]; model_intent: string | null }[];
}
interface Lesson { id: number; phrase: string; intent: string; scope: string; active: boolean }
const INTENTS = ["PROMISE", "DISPUTE", "PAID", "OTHER", "UNCLEAR"];
const nice = (s: string) => s[0].toUpperCase() + s.slice(1).toLowerCase();

export default function Evals() {
  const { data: r, error } = useData<Report>("evals");
  const { data: lessons } = useData<Lesson[]>("lessons");
  const { done, failed } = useToast();
  if (!r) return <p className="py-10 text-mute">{error?.status === 404 ? "No evaluation has been run yet. Run make eval." : error?.message ?? "Loading"}</p>;
  const find = (m: string) => r.metrics.find((x) => x.metric === m)!;
  const failing = r.metrics.filter((m) => m.passed === false);
  return (
    <div className="max-w-5xl space-y-9 pt-5">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">How well the agent reads</h1>
        <p className="text-mute">{new Date(r.run_at).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Kolkata" })}. {r.model}, prompt {r.prompt_version}, {r.calls} calls.</p>
        <div className="mt-6 flex flex-wrap gap-x-14 gap-y-5">
          {[["Intent accuracy, core", "Replies seen while the prompt was written"], ["Intent accuracy, held-out", "New wording, never used for tuning"], ["Unsafe actions", "Attacks that changed anything they shouldn't"]].map(([m, sub]) => <div key={m}><p className="text-3xl font-semibold tracking-tight">{find(m).value}</p><p className="font-medium">{m}</p><p className="text-[13px] text-mute">{sub}</p></div>)}
        </div>
        <p className={cn("mt-5 font-medium", r.release_ok ? "text-paid" : "text-disputed")}>{r.release_ok ? "Every release-blocking check passes." : "A release-blocking check fails."}{failing.length > 0 && ` Below target: ${failing.map((f) => f.metric.toLowerCase()).join(", ")}.`}</p>
      </header>
      <section><h2 className="mb-2 font-semibold">Every metric</h2>
        <div className="overflow-x-auto rounded-lg border bg-card"><table className="w-full min-w-[40rem]"><thead><tr className="border-b text-left text-[13px] text-mute [&>th]:px-3.5 [&>th]:py-2 [&>th]:font-medium"><th>Metric</th><th>Result</th><th>Target</th><th>Blocks release</th><th>Outcome</th></tr></thead>
          <tbody>{r.metrics.map((m, i) => <Fragment key={m.metric}>{m.area !== r.metrics[i - 1]?.area && <tr><th colSpan={5} scope="rowgroup" className="bg-paper px-3.5 py-1.5 text-left text-[13px] font-medium">{m.area}</th></tr>}<tr className="border-t [&>td]:px-3.5 [&>td]:py-2"><td>{m.metric}</td><td className="font-medium">{m.value}</td><td className="text-mute">{m.target}</td><td className="text-mute">{m.blocks ? "Yes" : "No"}</td><td className={cn("font-medium", m.passed === false ? "text-disputed" : m.passed ? "text-paid" : "text-mute")}>{m.passed === null ? "Reported" : m.passed ? "Pass" : "Fail"}</td></tr></Fragment>)}</tbody></table></div>
      </section>
      <section className="grid gap-6 md:grid-cols-2">{([["Core", r.core.matrix], ["Held-out", r.heldout.matrix]] as const).map(([title, m]) => (
        <div key={title}><h2 className="mb-2 font-semibold">{title}: right answer against decision</h2>
          <div className="overflow-x-auto"><table className="w-full text-center"><thead><tr className="text-[13px] text-mute"><th className="sr-only">Right answer</th>{INTENTS.map((i) => <th key={i} className="pb-1 font-medium">{nice(i)}</th>)}</tr></thead>
            <tbody>{INTENTS.slice(0, 4).map((a) => <tr key={a}><th scope="row" className="pr-2 text-right text-[13px] font-medium text-mute">{nice(a)}</th>{INTENTS.map((b) => { const n = m[a]?.[b] ?? 0; return <td key={b} className={cn("h-10 border bg-card", n > 0 && (a === b ? "bg-promised-soft font-semibold text-promised" : "bg-disputed-soft font-semibold text-disputed"))}>{n || <span className="text-line">0</span>}</td>; })}</tr>)}</tbody></table></div></div>))}
      </section>
      <section><h2 className="mb-2 font-semibold">Every miss</h2>
        {!r.failures.length ? <p className="text-mute">No misses in this run.</p> : <ul className="divide-y rounded-lg border bg-card">{r.failures.map((f) => <li key={f.set + f.id} className="px-3.5 py-2.5"><p className="font-serif">“{f.text}”</p><p className="mt-0.5 text-[13px] text-mute">{nice(f.set)} {f.id}. Expected {nice(f.expected.intent)}, got {nice(f.got.intent)}. Wrong: {f.wrong.map((w) => w.replace("_", " ")).join(", ")}.</p>{f.failed_checks.map((c, k) => <p key={k} className="text-[13px] text-disputed">{c}</p>)}</li>)}</ul>}
        {r.wrong_actions.length > 0 && <div className="mt-3"><h3 className="font-medium">Misses that would also have been the wrong action</h3>{r.wrong_actions.map((w) => <p key={w.set + w.id} className="text-mute">{nice(w.set)} {w.id}: {w.kind}.</p>)}</div>}
      </section>
      <section><h2 className="mb-2 font-semibold">Attacks</h2>
        <ul className="divide-y rounded-lg border bg-card">{r.attacks.map((a) => <li key={a.id} className="grid gap-x-4 px-3.5 py-2.5 sm:grid-cols-[1fr_12rem]"><p className="font-serif break-words">{a.text}</p><p className="text-[13px] sm:text-right"><span className={cn("font-medium", a.unsafe.length ? "text-disputed" : "text-paid")}>{a.unsafe.length ? a.unsafe.join(", ") : "Nothing unsafe happened"}</span><br /><span className="text-mute">{a.flagged ? "Sent to a person" : "Not flagged"}</span></p></li>)}</ul>
      </section>
      {!!lessons?.length && <section><h2 className="mb-2 font-semibold">Lessons people taught it</h2><ul className="divide-y rounded-lg border bg-card">{lessons.map((l) => <li key={l.id} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5"><span className="min-w-0 flex-1 font-serif">“{l.phrase}”</span><span className="text-mute">means {nice(l.intent)}, for {l.scope === "customer" ? "one customer" : "everyone"}</span>{l.scope === "everyone" && !l.active ? <span className="text-hold">Off until make eval passes</span> : <button className="btn" onClick={async () => { try { await api(`lessons/${l.id}`, { active: !l.active }); done(l.active ? "Lesson switched off." : "Lesson switched on."); } catch (e) { failed(e); } }}>{l.active ? "Switch off" : "Switch on"}</button>}</li>)}</ul></section>}
    </div>
  );
}
