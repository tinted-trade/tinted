import type { NextConfig } from "next";

const HASHER = "./node_modules/@lightprotocol/hasher.rs/dist";

const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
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
