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
        duration: 3500,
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
          iconTheme: { primary: "rgb(var(--primary-rgb))", secondary: "#ffffff" },
          style: { borderLeft: "4px solid rgb(var(--primary-rgb))" },
        },
        error: {
          iconTheme: { primary: "rgb(var(--danger-rgb))", secondary: "#ffffff" },
          style: { borderLeft: "4px solid rgb(var(--danger-rgb))" },
        },
      }}
    />
  );
}
