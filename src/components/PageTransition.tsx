"use client";

import { motion } from "framer-motion";

export default function PageTransition({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // Abeer, 2026-11-30: "the top row... again scrolling and i cant see the
    // dates" — the y-slide here used to animate via an inline CSS
    // transform, and ANY ancestor with a transform (even translateY(0) at
    // rest) creates a new containing block that silently breaks
    // position: sticky for every descendant — including the timesheet/
    // reports grid's sticky date header, since this wraps every page.
    // Opacity-only keeps the fade without ever touching transform.
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.35, ease: "easeOut" }}
    >
      {children}
    </motion.div>
  );
}
