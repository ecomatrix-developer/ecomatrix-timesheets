"use client";

import { Toaster } from "react-hot-toast";

/**
 * Mounted once in the root layout. Replaces every browser-native
 * alert()/confirm() result message in the app with a themed toast —
 * styled to match the app's purple/glass design system rather than
 * react-hot-toast's plain default look.
 */
export default function ToastProvider() {
  return (
    <Toaster
      position="top-right"
      gutter={10}
      toastOptions={{
        // Abeer, 2026-12-02: "right now it quickly vanished so make that
        // increase timing" — these were disappearing before a longer
        // message (e.g. the PTO-cap warning) could be fully read.
        duration: 6000,
        style: {
          background: "var(--glass-bg-strong)",
          backdropFilter: "blur(var(--glass-blur)) saturate(160%)",
          WebkitBackdropFilter: "blur(var(--glass-blur)) saturate(160%)",
          color: "var(--foreground)",
          fontSize: "0.875rem",
          padding: "0.75rem 1rem",
          borderRadius: "var(--radius-md)",
          boxShadow: "var(--glass-shadow)",
          border: "1px solid var(--glass-border)",
        },
        success: {
          duration: 6000,
          iconTheme: { primary: "rgb(var(--primary-rgb))", secondary: "#ffffff" },
          style: { borderLeft: "4px solid rgb(var(--primary-rgb))" },
        },
        error: {
          duration: 8000,
          iconTheme: { primary: "rgb(var(--danger-rgb))", secondary: "#ffffff" },
          style: { borderLeft: "4px solid rgb(var(--danger-rgb))" },
        },
      }}
    />
  );
}
