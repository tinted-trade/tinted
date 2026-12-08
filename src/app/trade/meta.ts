import type { Metadata } from "next";
import { brand } from "@/brand";

/** Title, canonical and share tags for a page of the terminal. */
export function tradeMeta(name: string, path: string): Metadata {
  const title = `${name} | ${brand.name}`;
  const images = [{ url: "/brand/og-trade.png", width: 1200, height: 630, alt: `${brand.name} terminal` }];
  return {
    title: name,
    alternates: { canonical: path },
    openGraph: { title, description: brand.description, url: path, siteName: brand.name, type: "website", images },
    twitter: { card: "summary_large_image", site: brand.x.handle, creator: brand.x.handle, title, description: brand.description, images: ["/brand/og-trade.png"] },
  };
}
