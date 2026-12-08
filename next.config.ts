import type { NextConfig } from "next";

const HASHER = "./node_modules/@lightprotocol/hasher.rs/dist";

const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      // The proving files never change for a given name; no need to revalidate them on every proof.
      { source: "/privacy-cash/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=86400" }] },
    ];
  },
  async redirects() {
    return [{ source: "/:path*", has: [{ type: "host", value: "www.tinted.trade" }], destination: "https://tinted.trade/:path*", permanent: true }];
  },
  turbopack: {
    resolveAlias: {
      // The Rings hasher's browser build points at its wasm files with bare
      // names in `new URL(name, import.meta.url)`. Turbopack resolves those as
      // packages, so map them to the files shipped in the package.
      "hasher_wasm_simd_bg.wasm": `${HASHER}/hasher_wasm_simd_bg.wasm`,
      "light_wasm_hasher_bg.wasm": `${HASHER}/light_wasm_hasher_bg.wasm`,
    },
  },
};

export default nextConfig;
