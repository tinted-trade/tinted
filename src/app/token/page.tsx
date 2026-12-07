import type { Metadata } from "next";
import { brand } from "@/brand";
import { TokenPage } from "@/components/token/TokenPage";
import "@/components/landing/landing.css";
import "@/components/token/token.css";

const title = `$TINTED | ${brand.name}`;
const description = `Where every ${brand.name} fee goes. 100% of product fees buy back and burn $TINTED.`;

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/token" },
  openGraph: {
    title,
    description,
    url: "/token",
    siteName: brand.name,
    type: "website",
    images: [{ url: brand.logo.og, width: 1200, height: 630, alt: `${brand.name}. ${brand.tagline}` }],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: [brand.logo.og],
  },
};

/** /token: where every fee goes. */
export default function Page() {
  return <TokenPage />;
}
