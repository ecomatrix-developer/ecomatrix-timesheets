"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { FaLock } from "react-icons/fa";
import { verifyMyDocumentsPasswordAction } from "@/app/(actions)/documentActions";
import { toast } from "@/lib/toast";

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

  // Abeer, 2026-11-30/12-01: "again its showing that passwords list from
  // chrome" — turns out Chrome's saved-credential dropdown is tied to
  // input[type="password"] ITSELF, basically regardless of autocomplete
  // hints (new-password, one-time-code — tried both, screenshotted both
  // still showing it). The only reliable fix is to not use
  // type="password" at all: this is type="text", visually masked into
  // dots via the -webkit-text-security CSS trick below, so Chrome never
  // recognizes it as a password field to attach any suggestion UI to in
  // the first place — paired with:
  //  - a random field name, generated fresh per page load (useState lazy
  //    init) — defeats any name/id-based saved-value matching too.
  //  - autoComplete="off" on the <form> itself too — Chrome also checks
  //    the form's own attribute, not just the input's.
  //  - starts `readOnly` and only becomes editable on first focus (set
  //    directly on the DOM node, not just React state, so there's no
  //    timing gap) — Chrome decides whether a field is "fillable" when it
  //    first scans the page, so a field that's read-only at that moment
  //    is skipped.
  // Abeer, 2026-12-01: hydration mismatch — Math.random()/Date.now() in a
  // useState initializer runs once during SSR and again on the client,
  // producing two different names for the same render, which React flags
  // as a mismatch. A fixed name for the initial (server-matching) render,
  // randomized only in an effect AFTER hydration completes, sidesteps
  // this entirely — that's a normal post-mount state update, not part of
  // the hydration check.
  const [fieldName, setFieldName] = useState("docs-reentry-field");
  useEffect(() => {
    setFieldName(`pw_${Math.random().toString(36).slice(2)}_${Date.now()}`);
  }, []);
  const [readOnly, setReadOnly] = useState(true);

  function unlockField(e: React.FocusEvent<HTMLInputElement>) {
    e.currentTarget.removeAttribute("readonly");
    setReadOnly(false);
  }

  // Abeer, 2026-11-30: "they can copy paste there as well they need to
  // type they cant use the saved passwords" — blocks Ctrl+V, right-click
  // Paste, and a drag-drop of text (the paste event fires for all three).
  function blockPaste(e: React.ClipboardEvent<HTMLInputElement> | React.DragEvent<HTMLInputElement>) {
    e.preventDefault();
    toast.error("Please type your password — pasting isn't allowed here.");
  }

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
        <form onSubmit={handleSubmit} className="w-full flex flex-col gap-3" autoComplete="off">
          <input
            type="text"
            inputMode="text"
            name={fieldName}
            autoComplete="off"
            readOnly={readOnly}
            data-lpignore="true"
            data-1p-ignore=""
            data-bwignore="true"
            data-form-type="other"
            autoFocus
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onFocus={unlockField}
            onPaste={blockPaste}
            onDrop={blockPaste}
            placeholder="Password"
            spellCheck={false}
            style={{ WebkitTextSecurity: "disc", textSecurity: "disc" } as React.CSSProperties}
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
