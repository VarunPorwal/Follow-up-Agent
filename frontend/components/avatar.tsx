import { cn } from "@/lib/cn";

const TONES = ["bg-[#2f4dbd]", "bg-[#7a35d6]", "bg-[#c4560a]", "bg-[#0a7d56]", "bg-[#c0246b]", "bg-[#0b7285]"];

/** The same customer always gets the same colour. */
export function Avatar({ name, className }: { name: string; className?: string }) {
  const n = [...name].reduce((h, c) => (h * 53 + c.charCodeAt(0)) >>> 0, 7);
  return <span aria-hidden className={cn("grid size-9 shrink-0 place-items-center rounded-xl text-[13px] font-semibold text-white shadow-[inset_0_1px_0_rgb(255_255_255/.28),0_3px_7px_-2px_rgb(40_32_18/.4)]", TONES[n % TONES.length], className)}>{name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("")}</span>;
}
