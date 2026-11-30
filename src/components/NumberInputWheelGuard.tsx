"use client";

import { useEffect } from "react";

/**
 * Abeer, 2026-11-30: "remove the mouse scroll to increase/decrease hours
 * in the timesheets and anywhere prevent that scrolling" — browsers
 * change a focused `type="number"` input's value when the mouse wheel is
 * scrolled over it, independent of whether its +/- spinner arrows are
 * hidden (see the `input[type="number"]` rule in globals.css, which only
 * hides the arrows, not this). A single app-wide guard here covers every
 * number input in the app, present and future, instead of adding an
 * onWheel handler to each one individually. Blurring on wheel (rather
 * than preventDefault, which `{ passive: true }` can't do anyway) is the
 * standard fix: once the input isn't focused, the wheel just scrolls the
 * page normally and no longer touches the input's value.
 */
export default function NumberInputWheelGuard() {
  useEffect(() => {
    function handleWheel() {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement && el.type === "number") {
        el.blur();
      }
    }
    window.addEventListener("wheel", handleWheel, { passive: true });
    return () => window.removeEventListener("wheel", handleWheel);
  }, []);

  return null;
}
