import type { Metadata } from "next";
import Link from "next/link";
import { brand } from "@/brand";
import { Wordmark } from "@/components/landing/Logo";
import "@/components/landing/landing.css";

export const metadata: Metadata = { title: `Page not found | ${brand.name}`, alternates: { canonical: null }, robots: { index: false } };

/** Unknown addresses: the site's own 404, with one way home. */
export default function NotFound() {
  return (
    <div className="landing" style={{ minHeight: "100dvh", display: "flex", flexDirection: "column" }}>
      <div className="l-wrap" style={{ paddingTop: 28 }}>
        <Link href="/" aria-label={`${brand.name} home`}>
          <Wordmark size={22} />
        </Link>
      </div>
      <main className="l-wrap" style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", paddingBlock: 64 }}>
        <h1 className="l-h1">Page not found.</h1>
        <p className="l-lead">This address does not exist.</p>
        <div className="l-actions">
          <Link href="/" className="l-btn">
            Back home
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M1 7h11M7.5 2.5 12 7l-4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
            </svg>
          </Link>
        </div>
      </main>
    </div>
  );
}
