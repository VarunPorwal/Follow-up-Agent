import { cn } from "@/lib/cn";

const TONES = ["bg-[#e6ebff] text-[#2540c4]", "bg-[#f0e8ff] text-[#6b2cc4]", "bg-[#ffeedd] text-[#a84a06]", "bg-[#def5ea] text-[#0a7350]", "bg-[#fde8f2] text-[#ad1f60]", "bg-[#dff3f8] text-[#0a6779]"];

/** The same customer always gets the same colour. */
export function Avatar({ name, className }: { name: string; className?: string }) {
  const n = [...name].reduce((h, c) => (h * 53 + c.charCodeAt(0)) >>> 0, 7);
  return <span aria-hidden className={cn("grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold", TONES[n % TONES.length], className)}>{name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("")}</span>;
}
