"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { animate, motion, useReducedMotion } from "motion/react";

export const EASE = [0.2, 0.7, 0.2, 1] as const;

/** Sections arrive one after another, and those further down as they are scrolled to. */
export function Reveal({ i = 0, className, children }: { i?: number; className?: string; children: ReactNode }) {
  return <motion.div initial={{ opacity: 0, y: 26 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, amount: "some" }} transition={{ duration: 0.55, delay: i * 0.07, ease: EASE }} className={className}>{children}</motion.div>;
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
