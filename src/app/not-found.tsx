import Link from "next/link";
import { FaCompass, FaHome } from "react-icons/fa";

// Next.js renders this for any route that calls notFound() or simply
// doesn't match a page — it mounts inside the root layout, so the
// Sidebar/BackgroundGlow/ToastProvider around it are already in place.
export default function NotFound() {
  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4">
      <div className="glass-strong max-w-md w-full p-8 flex flex-col items-center text-center gap-4">
        <div className="h-16 w-16 rounded-full glass-inset flex items-center justify-center text-accent">
          <FaCompass className="h-7 w-7" />
        </div>
        <div>
          <p className="text-5xl font-bold tracking-tight">404</p>
          <h1 className="text-lg font-semibold mt-2">Page not found</h1>
          <p className="text-muted text-sm mt-1">
            The page you&apos;re looking for doesn&apos;t exist, moved, or you may not have
            access to it.
          </p>
        </div>
        <Link
          href="/dashboard"
          className="btn-primary inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm mt-2"
        >
          <FaHome className="h-3.5 w-3.5" /> Back to Dashboard
        </Link>
      </div>
    </div>
  );
}
