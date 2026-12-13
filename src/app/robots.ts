import type { MetadataRoute } from "next";

// Internal, login-gated timesheet tool — nothing here should be indexed.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      disallow: "/",
    },
  };
}
