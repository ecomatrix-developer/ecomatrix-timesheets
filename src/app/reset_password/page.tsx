import { validateResetTokenAction } from "@/app/(actions)/authActions";
import ResetPasswordForm from "./ResetPasswordForm";
import LoginIllustration from "@/components/LoginIllustration";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const { valid } = token ? await validateResetTokenAction(token) : { valid: false };

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10">
      <div className="glass-strong w-full max-w-4xl overflow-hidden grid grid-cols-1 md:grid-cols-2 rounded-2xl">
        <div className="hidden md:block">
          <LoginIllustration />
        </div>
        <div className="flex items-center justify-center p-8 sm:p-12">
          <ResetPasswordForm token={token ?? ""} valid={valid} />
        </div>
      </div>
    </div>
  );
}
