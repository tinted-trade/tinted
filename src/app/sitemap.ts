import type { MetadataRoute } from "next";
import { brand } from "@/brand";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/trade", "/trade/predictions", "/token"].map((p) => ({ url: `${brand.url}${p}` }));
}
