"use client";

import dynamic from "next/dynamic";

// ssr:false isn't allowed directly inside a Server Component (page.tsx) in
// the app router — this client wrapper is the boundary that makes it legal.
// See LoginIllustration.tsx for why it's lazy-loaded at all.
const LoginIllustration = dynamic(() => import("@/components/LoginIllustration"), {
  ssr: false,
});

export default LoginIllustration;
