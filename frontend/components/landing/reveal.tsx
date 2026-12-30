"use client";

import { domAnimation, LazyMotion, m, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

import { useHydrated } from "@/components/workspace/use-media-query";

/** Fades content up once as it scrolls into view. Static when reduced motion is requested. */
export function Reveal({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  // useReducedMotion reads matchMedia on the first client render while the server
  // can't, so only act on it after hydration to keep the markup identical.
  const prefersReduced = useReducedMotion();
  const reduce = useHydrated() && prefersReduced;
  if (reduce) return <div className={className}>{children}</div>;
  return (
    <LazyMotion features={domAnimation} strict>
      <m.div
        className={className}
        initial={{ opacity: 0, y: 12 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.2 }}
        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1], delay }}
      >
        {children}
      </m.div>
    </LazyMotion>
  );
}
