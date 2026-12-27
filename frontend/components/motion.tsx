"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { animate, motion, useMotionTemplate, useMotionValue, useReducedMotion, useSpring, useTransform } from "motion/react";
import { cn } from "@/lib/cn";

export const EASE = [0.2, 0.7, 0.2, 1] as const;

/** Sections arrive one after another, top to bottom. */
export function Reveal({ i = 0, className, children }: { i?: number; className?: string; children: ReactNode }) {
  return <motion.div initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, delay: i * 0.07, ease: EASE }} className={className}>{children}</motion.div>;
}

/** A number that rolls to its new value. Screen readers get the final one straight away. */
export function Rolling({ value, format }: { value: number; format: (n: number) => string }) {
  const el = useRef<HTMLSpanElement>(null), last = useRef(0), still = useReducedMotion();
  useEffect(() => {
    if (still || last.current === value) { last.current = value; if (el.current) el.current.textContent = format(value); return; }
    const run = animate(last.current, value, { duration: 0.9, ease: EASE, onUpdate: (v) => { last.current = v; if (el.current) el.current.textContent = format(Math.round(v)); } });
    return () => run.stop();
  }, [value, format, still]);
  return <><span ref={el} aria-hidden /><span className="sr-only">{format(value)}</span></>;
}

/** A card resting on two more, leaning slightly towards a mouse, with light that follows it. */
export function DepthCard({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  const still = useReducedMotion();
  const x = useMotionValue(0.85), y = useMotionValue(0), soft = { stiffness: 140, damping: 20 };
  const sx = useSpring(x, soft), sy = useSpring(y, soft), lean = useMotionValue(0), on = useSpring(lean, soft);
  const rotateY = useTransform(() => (sx.get() - 0.5) * 3.2 * on.get()), rotateX = useTransform(() => (0.5 - sy.get()) * 4 * on.get());
  const gx = useTransform(sx, (v) => `${v * 100}%`), gy = useTransform(sy, (v) => `${v * 100}%`);
  const glow = useMotionTemplate`radial-gradient(26rem 16rem at ${gx} ${gy}, rgb(126 150 255 / .42), transparent 70%)`;
  return (
    <div className="relative mb-4 [perspective:1100px]">
      <i aria-hidden className="absolute inset-x-8 -bottom-3.5 h-16 rounded-2xl bg-[#b9c2e3]" /><i aria-hidden className="absolute inset-x-4 -bottom-1.5 h-16 rounded-2xl bg-[#7f8fcb]" />
      <motion.section aria-label={label} style={{ rotateX, rotateY }} className={cn("on-dark balance relative overflow-hidden rounded-2xl text-white", className)}
        onPointerMove={(e) => { if (still || e.pointerType !== "mouse") return; const r = e.currentTarget.getBoundingClientRect(); x.set((e.clientX - r.left) / r.width); y.set((e.clientY - r.top) / r.height); lean.set(1); }}
        onPointerLeave={() => { x.set(0.85); y.set(0); lean.set(0); }}>
        <motion.i aria-hidden className="absolute inset-0" style={{ background: glow }} />
        <div className="relative">{children}</div>
      </motion.section>
    </div>
  );
}
