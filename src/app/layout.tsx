import type { Metadata, Viewport } from "next";
import { brand } from "@/brand";
import { fontVariables } from "./fonts";
import "./globals.css";

/** Search and share text. Kept here so the landing speaks of one private wallet. */
const description = "Trade Solana perps and predictions from a private wallet. Nothing on chain links it to you.";

export const metadata: Metadata = {
  metadataBase: new URL(brand.url),
  title: `${brand.name}. ${brand.tagline}`,
  description,
  applicationName: brand.name,
  alternates: { canonical: "/" },
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/brand/favicon.svg", type: "image/svg+xml" },
      { url: "/brand/favicon-32.png", sizes: "32x32", type: "image/png" },
    ],
    apple: "/brand/apple-touch-icon.png",
  },
  openGraph: {
    title: `${brand.name}. ${brand.tagline}`,
    description,
    url: "/",
    siteName: brand.name,
    type: "website",
    images: [{ url: brand.logo.og, width: 1200, height: 630, alt: `${brand.name}. ${brand.tagline}` }],
  },
  twitter: {
    card: "summary_large_image",
    site: brand.x.handle,
    creator: brand.x.handle,
    title: `${brand.name}. ${brand.tagline}`,
    description,
    images: [brand.logo.og],
  },
};

export const viewport: Viewport = {
  themeColor: "#0b0b0a",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={fontVariables}>
      <body>{children}</body>
    </html>
  );
}
