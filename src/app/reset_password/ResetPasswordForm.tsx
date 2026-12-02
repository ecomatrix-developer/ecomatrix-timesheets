"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import Image from "next/image";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  resetPasswordWithTokenAction,
  type ResetPasswordWithTokenState,
} from "@/app/(actions)/authActions";

const initialState: ResetPasswordWithTokenState = {};

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <motion.button
      whileTap={{ scale: 0.97 }}
      type="submit"
      disabled={pending}
      className="btn-primary w-full py-2.5 mt-2"
    >
      {pending ? "Resetting…" : "Reset Password"}
    </motion.button>
  );
}

export default function ResetPasswordForm({
  token,
  valid,
}: {
  token: string;
  valid: boolean;
}) {
  const [state, formAction] = useActionState(resetPasswordWithTokenAction, initialState);

  return (
    <motion.div
      initial={{ opacity: 0, y: 24, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.5, ease: "easeOut" }}
      className="w-full max-w-sm"
    >
      <div className="flex flex-col items-center gap-2 mb-6 text-center">
        <div className="relative w-48 h-12 sm:w-64 sm:h-16">
          <Image
            src="/logo.png"
            alt="Eco Matrix Engineering"
            fill
            className="object-contain"
            priority
            sizes="(min-width: 640px) 256px, 192px"
          />
        </div>
        <p className="text-sm text-muted">Reset your password</p>
      </div>

      {!valid && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">
            This reset link is invalid or has expired. Please request a new one from the login
            page.
          </p>
          <Link href="/login" className="btn-primary w-full py-2.5 text-center">
            Back to Login
          </Link>
        </div>
      )}

      {valid && state?.success && (
        <div className="flex flex-col gap-4">
          <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 dark:text-emerald-300 dark:bg-emerald-950/40 dark:border-emerald-800/50">
            Your password has been reset. You can now sign in with your new password.
          </div>
          <Link href="/login" className="btn-primary w-full py-2.5 text-center">
            Go to Login
          </Link>
        </div>
      )}

      {valid && !state?.success && (
        <form action={formAction} className="flex flex-col gap-4">
          <input type="hidden" name="token" value={token} />
          <div>
            <label className="text-sm font-medium mb-1 block" htmlFor="password">
              New Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={6}
              className="glass-input w-full px-3 py-2.5"
            />
          </div>
          <div>
            <label className="text-sm font-medium mb-1 block" htmlFor="confirmPassword">
              Confirm New Password
            </label>
            <input
              id="confirmPassword"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              required
              minLength={6}
              className="glass-input w-full px-3 py-2.5"
            />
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
      )}
    </motion.div>
  );
}
