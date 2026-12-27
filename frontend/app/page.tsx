"use client";
import { useEffect } from "react";
import type { AppState, CaseRow } from "@/lib/types";
import { useData } from "@/lib/data";
import { typing } from "@/components/actions";
import { AllClear, FirstRun, grouped, Worklist } from "@/components/worklist";
import { usePanel } from "@/components/shell";

/** Everything that needs a person, on one page. Most rows can be answered without opening them. */
export default function Attention() {
  const { data: state } = useData<AppState>("state");
  const { data: cases, error } = useData<CaseRow[]>("cases");
  const { params, go } = usePanel();
  const openId = Number(params.get("case")) || null;
  const open = (id: number | null) => go({ case: id ? String(id) : null }, true);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || !cases?.length || document.querySelector('[role="dialog"], [role="menu"]')) return;
      const step = e.key === "j" ? 1 : e.key === "k" ? -1 : 0;
      if (!step) return;
      const order = grouped(cases).flatMap((g) => g.list), at = order.findIndex((c) => c.id === openId);
      const next = order[at < 0 ? 0 : at + step];
      if (next) { e.preventDefault(); open(next.id); }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  let body;
  if (!state || !cases) body = <p className="text-mute">{error ? error.message : "Loading"}</p>;
  else if (cases.length) body = <Worklist cases={cases} state={state} openId={openId} open={open} />;
  else if (state.counts.NOT_STARTED === Object.values(state.counts).reduce((a, b) => a + b, 0)) body = <FirstRun state={state} />;
  else body = <AllClear state={state} />;
  return <div className="mx-auto max-w-[960px] pt-8">{body}</div>;
}
