/**
 * Name and positioning live here, so the product can be renamed in one place.
 * Colours, type and motion live in src/styles/tokens.css.
 * Logo files live in public/brand/, partner logos and their sources in public/brand/partners/.
 */

export type Partner = {
  /** The partner's own name, used as alt text. */
  name: string;
  /** Official logo file under /public, light-on-dark variant. Never redrawn. */
  logo: string;
  /** Width / height of the logo's viewBox, so every logo sits on one height. */
  ratio: number;
  /** Optical size tweak against the shared height (1 = shared height). */
  scale?: number;
  /** What the partner does for Tinted, e.g. "Perps on Phoenix". */
  label: string;
  href: string;
};

export const brand = {
  name: "Tinted",
  tagline: "Privacy. Perps. Predictions.",
  description:
    "Trade Solana perps and predictions from a wallet that isn’t linked to yours.",
  shortTagline: "Trade in private.",
  storagePrefix: "tinted",
  /** User-facing name of the separate trading wallet. */
  walletName: "Tinted wallet",
  walletExplainer:
    "A second wallet for trading, kept in this browser and funded privately.",
  /** Public address of the site. Used for metadata and the share image. Domain not bought yet. */
  url: "https://tinted.trade",
  /** The X account, linked with the X logo in the header and footer. */
  x: { handle: "@tintedtrade", href: "https://x.com/tintedtrade" },
  /** Where "Open terminal" goes. */
  terminalPath: "/trade",
  /** Mark and wordmark files (the React versions live in src/components/landing/Logo.tsx). */
  logo: {
    mark: "/brand/tinted-mark.svg",
    wordmark: "/brand/tinted-wordmark.svg",
    og: "/brand/og.png",
  },
  /** Quiet line on the landing (hero and footer). Set to null to remove it. */
  hackathon: {
    label: "A Solana Perps and Prediction Markets Hackathon entry",
    date: "December 2026",
    href: "https://hackathons.solana.com/hackathons/perps-and-prediction-markets",
  } as { label: string; date: string; href: string } | null,
  /**
   * The "built with" strip on the landing. Change a label, reorder or remove an entry here.
   * Every logo is an official file; *-mono.svg variants sit next to each one.
   */
  partners: [
    { name: "Solana", logo: "/brand/partners/solana-wordmark-white.svg", ratio: 646 / 96, scale: 0.86, label: "Built on Solana", href: "https://solana.com" },
    { name: "Phoenix", logo: "/brand/partners/phoenix-wordmark-orange.svg", ratio: 377 / 61, scale: 0.9, label: "Perps on Phoenix", href: "https://phoenix.trade" },
    { name: "Jupiter", logo: "/brand/partners/jupiter-wordmark-white.svg", ratio: 104 / 32, scale: 1.25, label: "Predictions on Jupiter", href: "https://jup.ag" },
    { name: "Privacy Cash", logo: "/brand/partners/privacycash-mark-96.png", ratio: 1, scale: 1.3, label: "Privacy by Privacy Cash", href: "https://www.privacycash.org" },
    { name: "Helius", logo: "/brand/partners/helius-wordmark-white.svg", ratio: 562 / 118, scale: 1, label: "Infrastructure by Helius", href: "https://www.helius.dev" },
  ] as Partner[],
} as const;
