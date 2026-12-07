"use client";

import { useEffect } from "react";
import Link from "next/link";
import { FaExclamationTriangle, FaRedo, FaHome } from "react-icons/fa";

// Next.js's segment-level error boundary — catches any error thrown while
// rendering a page or in its server data-fetching, anywhere under this
// layout. Must be a Client Component. reset() re-renders the segment
// without a full page reload (tries again instead of just navigating away).
export default function Error({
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
    <div className="min-h-[70vh] flex items-center justify-center px-4">
      <div className="glass-strong max-w-md w-full p-8 flex flex-col items-center text-center gap-4">
        <div className="h-16 w-16 rounded-full glass-inset flex items-center justify-center text-danger">
          <FaExclamationTriangle className="h-7 w-7" />
        </div>
        <div>
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <p className="text-muted text-sm mt-1">
            An unexpected error occurred while loading this page. You can try again, or head
            back to the dashboard.
          </p>
          {error.digest && (
            <p className="text-xs text-muted mt-2 font-mono">Error ref: {error.digest}</p>
          )}
        </div>
        <div className="flex items-center gap-3 mt-2">
          <button onClick={() => reset()} className="btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-sm">
            <FaRedo className="h-3.5 w-3.5" /> Try Again
          </button>
          <Link href="/dashboard" className="btn-ghost inline-flex items-center gap-2 px-5 py-2.5 text-sm">
            <FaHome className="h-3.5 w-3.5" /> Dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
