"use client";

import { useActionState, useState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import Image from "next/image";
import { motion } from "framer-motion";
import { loginAction, requestPasswordResetAction, type LoginState } from "@/app/(actions)/authActions";
import Modal from "@/components/Modal";
import { toast } from "@/lib/toast";

const initialState: LoginState = {};

/**
 * 2026-12-02: real self-service reset, keyed by EMAIL rather than
 * username — "majorly username wont be easly remebered" — since the email
 * on file is also where the reset link has to be sent anyway. Submitting
 * emails that address a reset link that lets the user set a new password
 * themselves on /reset_password, no admin involved. The confirmation
 * message is identical whether or not the email matches an account, so
 * this can't be used to probe for valid accounts.
 *
 * The dialog closes itself the moment the request completes (confirmation
 * is a toast instead of staying inline in the modal) — "when we click on
 * send link then automatically make that dialog box close".
 */
function ForgotPasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      await requestPasswordResetAction(email);
      toast.success(
        "If that email matches an account, a password reset link has been sent to it."
      );
      setEmail("");
      onClose();
    });
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        onClose();
        setEmail("");
      }}
      title="Request Password Reset"
    >
      <p className="text-sm text-muted mb-4">
        Enter the email on your account to receive a password reset link.
      </p>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <div>
          <label className="text-sm font-medium mb-1 block" htmlFor="resetEmail">
            Email
          </label>
          <input
            id="resetEmail"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="glass-input w-full px-3 py-2"
          />
        </div>
        <button type="submit" disabled={pending} className="btn-primary w-full py-2">
          {pending ? "Sending…" : "Send Reset Link"}
        </button>
      </form>
    </Modal>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <motion.button
      whileTap={{ scale: 0.97 }}
      type="submit"
      disabled={pending}
      className="btn-primary w-full py-2.5 mt-2"
    >
      {pending ? "Signing in…" : "Sign In"}
    </motion.button>
  );
}

export default function LoginForm({ timeoutNotice }: { timeoutNotice?: boolean }) {
  const [state, formAction] = useActionState(loginAction, initialState);
  const [forgotOpen, setForgotOpen] = useState(false);

  return (
    <motion.div
      initial={{ opacity: 0, y: 24, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.5, ease: "easeOut" }}
      className="w-full max-w-sm"
    >
      <div className="flex flex-col items-center gap-2 mb-6 text-center">
        <div className="relative w-48 h-12 sm:w-64 sm:h-16">
          <Image src="/logo.png" alt="Eco Matrix Engineering" fill className="object-contain" priority sizes="(min-width: 640px) 256px, 192px" />
        </div>
        <p className="text-sm text-muted">Sign in to continue</p>
      </div>

      {timeoutNotice && (
        <motion.p
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4 dark:text-amber-300 dark:bg-amber-950/40 dark:border-amber-800/50"
        >
          You were signed out after 30 minutes of inactivity. Please sign in again.
        </motion.p>
      )}

      <form action={formAction} className="flex flex-col gap-4">
        <div>
          <label className="text-sm font-medium mb-1 block" htmlFor="username">
            Email
          </label>
          <input
            id="username"
            name="username"
            type="text"
            autoComplete="username"
            required
            className="glass-input w-full px-3 py-2.5"
          />
        </div>
        <div>
          <label className="text-sm font-medium mb-1 block" htmlFor="password">
            Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            className="glass-input w-full px-3 py-2.5"
          />
        </div>

        <div className="text-right -mt-2">
          <button
            type="button"
            onClick={() => setForgotOpen(true)}
            // Darker than text-accent on purpose: at this 12px size,
            // text-accent (#2f6bff) only hits a 4.38:1 contrast ratio
            // against the card background, just under WCAG's 4.5:1
            // minimum. This blue clears it without touching the global
            // accent color used everywhere else.
            className="text-xs text-[#1d4ed8] hover:underline"
          >
            Forgot Password?
          </button>
        </div>

        {state?.error && (
          <motion.p
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            className="text-sm text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2"
          >
            {state.error}
          </motion.p>
        )}

        <SubmitButton />
      </form>

      <ForgotPasswordModal open={forgotOpen} onClose={() => setForgotOpen(false)} />
    </motion.div>
  );
}
