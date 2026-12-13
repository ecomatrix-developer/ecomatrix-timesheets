import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import LoginForm from "./LoginForm";
// Purely decorative (hidden on mobile) but statically pulls in lottie-react's
// full animation engine — one of the largest JS chunks Lighthouse flagged on
// this page. Lazy-loaded via a client wrapper so it stays off the critical
// path; the form itself is interactive well before this finishes loading.
import LoginIllustration from "@/components/LoginIllustrationLazy";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const session = await getSession();
  if (session) redirect("/dashboard");

  const { reason } = await searchParams;

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10">
      <div className="glass-strong w-full max-w-4xl overflow-hidden grid grid-cols-1 md:grid-cols-2 rounded-2xl">
        <div className="hidden md:block">
          <LoginIllustration />
        </div>
        <div className="flex items-center justify-center p-8 sm:p-12">
          <LoginForm timeoutNotice={reason === "timeout"} />
        </div>
      </div>
    </div>
  );
}
