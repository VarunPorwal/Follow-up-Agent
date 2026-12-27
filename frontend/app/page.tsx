"use client";
import { useEffect, useRef, useState } from "react";
import type { AppState, CaseRow } from "@/lib/types";
import { useData } from "@/lib/data";
import { typing } from "@/components/actions";
import { AllClear, FirstRun, Letter, Pile } from "@/components/desk";
import { usePanel } from "@/components/shell";

/** One letter, one question. The next letter slides up once this one is settled. */
export default function Attention() {
  const { data: state } = useData<AppState>("state");
  const { data: cases, error } = useData<CaseRow[]>("cases");
  const { params, go } = usePanel();
  const [leaving, setLeaving] = useState<{ id: number; word: string } | null>(null);
  const last = useRef(0);
  const wanted = cases?.findIndex((c) => c.id === Number(params.get("case"))) ?? -1;
  if (wanted >= 0 && !leaving) last.current = wanted;
  const at = Math.min(last.current, Math.max(0, (cases?.length ?? 1) - 1));
  const shown = leaving?.id ?? cases?.[at]?.id;
  const pick = (id: number) => go({ case: String(id) }, true);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || leaving || !cases?.length || document.querySelector('[role="dialog"]')) return;
      const step = e.key === "j" || e.key === "ArrowRight" ? 1 : e.key === "k" || e.key === "ArrowLeft" ? -1 : 0;
      const next = cases[at + step];
      if (step && next) { e.preventDefault(); pick(next.id); }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => { setLeaving(null); go({ case: null }, true); }, 1050);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving]);

  let body;
  if (!state || !cases) body = <p className="text-white/80">{error ? error.message : "Loading"}</p>;
  else if (shown) body = (
    <>
      {cases.length > 0 && <Pile cases={cases} at={at} pick={pick} />}
      <div key={shown} className="arrive mt-3"><Letter id={shown} depth={cases.length - 1} outcome={leaving?.word ?? null} onDone={(word) => setLeaving({ id: shown, word })} /></div>
    </>
  );
  else if (state.counts.NOT_STARTED === Object.values(state.counts).reduce((a, b) => a + b, 0)) body = <FirstRun state={state} />;
  else body = <AllClear state={state} />;
  return <div className="desk"><div className="mx-auto max-w-[720px] pt-6 sm:pt-9">{body}</div></div>;
}
