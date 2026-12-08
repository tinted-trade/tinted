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

const DEV = process.env.NODE_ENV !== "production";
/** Vercel's comment toolbar only appears on preview deployments. */
const PREVIEW = process.env.VERCEL_ENV === "preview";

/**
 * Everything the pages load, as a report-only policy for now: violations show in the browser console, nothing is
 * blocked. Next's inline bootstrap scripts need 'unsafe-inline' without nonces; the dev server also needs eval.
 * Privacy Cash proves in wasm inside blob workers. The browser reaches the chain only through /api/rpc; web3.js still
 * names the public websocket. Phoenix streams over its own websocket. The Helius TEE policy is for the Rings backend.
 */
const CSP_REPORT_ONLY = Object.entries({
  "default-src": ["'self'"],
  "script-src": ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", ...(DEV ? ["'unsafe-eval'"] : []), ...(PREVIEW ? ["https://vercel.live"] : [])],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:", "blob:", ...(PREVIEW ? ["https://vercel.live", "https://vercel.com"] : [])],
  "font-src": ["'self'", ...(PREVIEW ? ["https://vercel.live"] : [])],
  "connect-src": [
    "'self'",
    "https://perp-api.phoenix.trade",
    "wss://perp-api.phoenix.trade",
    "https://api3.privacycash.org",
    "wss://api.mainnet-beta.solana.com",
    "https://d3gbdb0egjwcw9.cloudfront.net",
    ...(PREVIEW ? ["https://vercel.live", "wss://ws-us3.pusher.com"] : []),
  ],
  "worker-src": ["'self'", "blob:"],
  "media-src": ["'self'"],
  "manifest-src": ["'self'"],
  "frame-src": PREVIEW ? ["https://vercel.live"] : ["'none'"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
})
  .map(([name, sources]) => `${name} ${sources.join(" ")}`)
  .join("; ");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: [...SECURITY_HEADERS, { key: "Content-Security-Policy-Report-Only", value: CSP_REPORT_ONLY }] },
      // The proving files never change for a given name; no need to revalidate them on every proof.
      { source: "/privacy-cash/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=86400" }] },
    ];
  },
  async redirects() {
    return [
      { source: "/:path*", has: [{ type: "host", value: "www.tinted.trade" }], destination: "https://tinted.trade/:path*", permanent: true },
      { source: "/leaderboard", destination: "/trade/leaderboard", permanent: true },
    ];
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
