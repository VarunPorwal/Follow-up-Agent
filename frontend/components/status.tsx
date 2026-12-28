import type { Status } from "@/lib/types";
import { cn } from "@/lib/cn";

export const STATUS: Record<Status, { label: string; cls: string; dot: string }> = {
  NOT_STARTED: { label: "Not started", cls: "bg-transparent text-mute ring-1 ring-inset ring-line", dot: "bg-[#cdd1de]" },
  CHASING: { label: "Chasing", cls: "bg-chasing-soft text-chasing", dot: "bg-chasing" },
  PROMISED: { label: "Promised", cls: "bg-promised-soft text-promised", dot: "bg-promised" },
  DISPUTED: { label: "Disputed", cls: "bg-disputed-soft text-disputed", dot: "bg-disputed" },
  AWAITING_CONFIRMATION: { label: "Awaiting confirmation", cls: "bg-awaiting-soft text-awaiting", dot: "bg-awaiting" },
  ON_HOLD: { label: "On hold", cls: "bg-hold-soft text-hold", dot: "bg-hold" },
  NO_RESPONSE: { label: "No response", cls: "bg-silent-soft text-silent", dot: "bg-silent" },
  PAID: { label: "Paid", cls: "bg-paid-soft text-paid", dot: "bg-paid" },
  CLOSED: { label: "Closed", cls: "bg-silent-soft text-mute", dot: "bg-[#8b98a3]" },
};
export const WITH_PERSON: Status[] = ["DISPUTED", "AWAITING_CONFIRMATION", "ON_HOLD", "NO_RESPONSE"];

export function StatusChip({ status, className }: { status: Status; className?: string }) {
  const s = STATUS[status];
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap transition-colors duration-500", s.cls, className)}>{s.label}</span>;
}
