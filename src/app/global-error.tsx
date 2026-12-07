"use client";

import { useEffect } from "react";
import "./globals.css";

// Only fires if the ROOT layout itself throws (e.g. getSession() blows up)
// — error.tsx can't catch that, since it renders inside the layout. Has to
// supply its own <html>/<body> since the real root layout never mounted.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en">
      <body className="antialiased font-sans bg-background text-foreground">
        <div className="min-h-screen flex items-center justify-center px-4">
          <div className="glass-strong max-w-md w-full p-8 flex flex-col items-center text-center gap-4">
            <div className="h-16 w-16 rounded-full glass-inset flex items-center justify-center text-danger text-2xl font-bold">
              !
            </div>
            <div>
              <h1 className="text-lg font-semibold">Application error</h1>
              <p className="text-muted text-sm mt-1">
                Something went badly wrong loading the app. Please try again.
              </p>
              {error.digest && (
                <p className="text-xs text-muted mt-2 font-mono">Error ref: {error.digest}</p>
              )}
            </div>
            <button onClick={() => reset()} className="btn-primary px-5 py-2.5 text-sm mt-2">
              Try Again
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
