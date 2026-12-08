import type { Metadata } from "next";

// Internal preview route: keep it out of search indexes. Metadata only, no markup.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function NoIndexLayout({ children }: { children: React.ReactNode }) {
  return children;
}
