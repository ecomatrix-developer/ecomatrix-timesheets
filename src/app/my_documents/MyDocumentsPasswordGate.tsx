"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { FaLock } from "react-icons/fa";
import { verifyMyDocumentsPasswordAction } from "@/app/(actions)/documentActions";

/**
 * Abeer, 2026-11-30: "it will ask for the user's login password... before
 * letting it in" — page.tsx renders this INSTEAD of the real documents
 * (MyDocumentsClient) whenever isMyDocumentsUnlocked(session.userId) is
 * false, so no document data is ever fetched or sent to the browser until
 * this succeeds. On success, router.refresh() re-runs the server
 * component, which now sees the unlock cookie and renders the real page.
 */
export default function MyDocumentsPasswordGate() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    startTransition(async () => {
      const result = await verifyMyDocumentsPasswordAction(password);
      if (!result.success) {
        setError(result.error ?? "Incorrect password.");
        return;
      }
      setPassword("");
      router.refresh();
    });
  }

  return (
    <div className="flex items-center justify-center min-h-[60vh]">
      <motion.div
        initial={{ opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.3, ease: "easeOut" }}
        className="glass-strong w-full max-w-sm p-6 flex flex-col items-center gap-4"
      >
        <div className="h-12 w-12 rounded-full bg-accent/10 flex items-center justify-center text-accent">
          <FaLock className="h-5 w-5" />
        </div>
        <div className="text-center">
          <h1 className="text-lg font-semibold">My Documents is locked</h1>
          <p className="text-sm text-muted mt-1">
            Re-enter your login password to view your documents.
          </p>
        </div>
        <form onSubmit={handleSubmit} className="w-full flex flex-col gap-3">
          <input
            type="password"
            autoComplete="current-password"
            autoFocus
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            className="glass-input w-full px-3 py-2.5"
          />
          {error && (
            <p className="text-sm text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">
              {error}
            </p>
          )}
          <button type="submit" disabled={pending} className="btn-primary w-full py-2.5">
            {pending ? "Checking…" : "Unlock"}
          </button>
        </form>
      </motion.div>
    </div>
  );
}
