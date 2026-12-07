import type { NextConfig } from "next";

const HASHER = "./node_modules/@lightprotocol/hasher.rs/dist";

const nextConfig: NextConfig = {
  reactStrictMode: true,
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
