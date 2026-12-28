import { cn } from "@/lib/cn";

const TONES = ["bg-chasing-soft text-chasing", "bg-awaiting-soft text-awaiting", "bg-hold-soft text-hold", "bg-paid-soft text-paid", "bg-pink-soft text-pink", "bg-teal-soft text-teal"];

/** The same customer always gets the same colour. */
export function Avatar({ name, className }: { name: string; className?: string }) {
  const n = [...name].reduce((h, c) => (h * 53 + c.charCodeAt(0)) >>> 0, 7);
  return <span aria-hidden className={cn("grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold avatar", TONES[n % TONES.length], className)}>{name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("")}</span>;
}
