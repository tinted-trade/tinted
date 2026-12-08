"use client";

import Link from "next/link";
import { brand } from "@/brand";
import { Mark, Wordmark } from "./landing/Logo";
import { Settings } from "./Settings";
import { WalletButton } from "./WalletButton";
import { useMinWidth } from "@/lib/ui-store";

export type View = "perps" | "predictions" | "portfolio" | "leaderboard";

const TABS: { view: View; href: string; label: string }[] = [
  { view: "perps", href: "/trade", label: "Perps" },
  { view: "predictions", href: "/trade/predictions", label: "Predictions" },
  { view: "portfolio", href: "/trade/portfolio", label: "Portfolio" },
  { view: "leaderboard", href: "/trade/leaderboard", label: "Leaderboard" },
];

export function TopBar({ view }: { view: View }) {
  const tablet = useMinWidth(768);
  return (
    <header className="flex h-[45px] shrink-0 items-stretch gap-3 min-[380px]:gap-4 md:h-11 border-b border-line pl-4 pr-1 md:gap-7 md:pr-4">
      <Link href="/" className="flex items-center gap-2 text-text" aria-label={`${brand.name} home`}>
        <span className="sm:hidden">
          <Mark size={17} />
        </span>
        <span className="hidden sm:inline">
          <Wordmark size={19} />
        </span>
      </Link>
      <nav className="flex min-w-0 items-stretch gap-3 min-[380px]:gap-4 md:gap-5">
        {TABS.map((t) => (
          <Link
            key={t.view}
            href={t.href}
            className={`-mb-px flex items-center border-b text-[12.5px] transition-colors ${
              view === t.view ? "border-text text-text" : "border-transparent text-muted hover:text-text"
            }`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <div className="ml-auto flex items-center gap-1 md:gap-4">
        {/* On phones the main wallet sits inside Settings; the account band carries Connect. */}
        <Settings wallet={!tablet} />
        {tablet && <WalletButton />}
      </div>
    </header>
  );
}
