"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { Providers } from "./Providers";
import { TopBar, type View } from "./TopBar";
import { AccountBand } from "./account/AccountBand";
import { MarketHeader } from "./perps/MarketHeader";
import { PriceChart } from "./perps/PriceChart";
import { Book, GroupSelect, OrderBook, Trades } from "./perps/OrderBook";
import { MarketStrip } from "./perps/MarketStrip";
import { MarketPalette } from "./perps/MarketPalette";
import { EventStrip } from "./predictions/EventStrip";
import { EventPalette } from "./predictions/EventPalette";
import { Btn, Tabs } from "./ui";
import { BottomBar, MobileSheet } from "./MobileSheet";
import { AssetIcon } from "./AssetIcon";
import { TradeTicket } from "./perps/TradeTicket";
import { Ledger } from "./perps/Ledger";
import { PredictionsView } from "./predictions/PredictionsView";
import { Portfolio } from "./portfolio/Portfolio";
import { Leaderboard } from "./leaderboard/Leaderboard";
import { Toasts } from "./Toasts";
import { StatusBar } from "./StatusBar";
import { useMarketFeeds, useSymbolFeeds } from "@/lib/perps/feeds";
import { useMarkets } from "@/lib/perps/market-store";
import { useTraderFeed } from "@/lib/perps/trader";
import { useActiveAccount } from "@/lib/account";
import { useFundsFeed } from "@/lib/funds";
import { useTintedFeeLoop } from "@/lib/predictions/tinted-fee";
import { getConnection } from "@/lib/solana/connection";
import { useMinWidth, usePalette, usePaletteHotkey, useSlipSheet } from "@/lib/ui-store";
import { useTicket } from "@/lib/perps/ticket-store";

function Feeds() {
  const selected = useMarkets((s) => s.selected);
  const account = useActiveAccount();
  useMarketFeeds();
  useSymbolFeeds(selected);
  useTraderFeed(account.address);
  useFundsFeed();
  useTintedFeeLoop(getConnection, account.address, account.signer, account.mode === "main");
  return null;
}

/**
 * Below 1120 px the book no longer fits beside the chart, so chart, book and trades share
 * one area with tabs. The chart stays mounted under the other two so it keeps its history.
 */
function NarrowWork() {
  const [tab, setTab] = useState<"chart" | "book" | "trades">("chart");
  const [mult, setMult] = useState(1);
  const tick = useMarkets((s) => s.markets[s.selected]?.priceTick ?? 0.01);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-[45px] shrink-0 items-stretch justify-between border-b border-line px-4 md:h-9">
        <Tabs
          value={tab}
          onChange={setTab}
          options={[
            { value: "chart", label: "Chart" },
            { value: "book", label: "Book" },
            { value: "trades", label: "Trades" },
          ]}
        />
        {tab === "book" && <GroupSelect mult={mult} onChange={setMult} />}
      </div>
      <div className="relative grid min-h-0 flex-1">
        <PriceChart />
        {tab !== "chart" && (
          <div className="absolute inset-0 z-10 flex flex-col bg-bg">{tab === "book" ? <Book step={tick * mult} /> : <Trades />}</div>
        )}
      </div>
    </div>
  );
}

/**
 * Phones: one column that scrolls (market, chart with book and trades as tabs, positions),
 * with Long and Short pinned to the bottom. Either opens the order slip in a sheet.
 */
function PhonePerps() {
  const open = useSlipSheet((s) => s.open);
  const setOpen = useSlipSheet((s) => s.setOpen);
  const symbol = useMarkets((s) => s.selected);
  const start = (side: "buy" | "sell") => {
    useTicket.getState().set({ side });
    setOpen(true);
  };
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <MarketHeader />
        <div className="flex h-[min(56dvh,460px)] min-h-[300px] flex-col border-b border-line">
          <NarrowWork />
        </div>
        <div className="flex min-h-[280px] flex-col">
          <Ledger />
        </div>
      </div>
      <BottomBar>
        <Btn size="lg" tone="up" className="min-h-12 flex-1" onClick={() => start("buy")}>
          Long
        </Btn>
        <Btn size="lg" tone="down" className="min-h-12 flex-1" onClick={() => start("sell")}>
          Short
        </Btn>
      </BottomBar>
      {open && (
        <MobileSheet
          onClose={() => setOpen(false)}
          title={
            <>
              <AssetIcon symbol={symbol} size={18} />
              {symbol} perpetual
            </>
          }
        >
          <TradeTicket />
        </MobileSheet>
      )}
    </>
  );
}

/**
 * The terminal. Top to bottom: the bar, the market strip, the account band (main wallet, the cut, the Tinted wallet),
 * then the work area. Perps: the market set large over a wide chart with the book beside it, and a
 * docked rail with the slip over the ledger.
 */
export function Terminal() {
  const path = usePathname() ?? "";
  const view: View = path.startsWith("/trade/predictions")
    ? "predictions"
    : path.startsWith("/trade/portfolio")
      ? "portfolio"
      : path.startsWith("/trade/leaderboard")
        ? "leaderboard"
        : "perps";
  const wide = useMinWidth(1120);
  const tablet = useMinWidth(768);
  const palette = usePalette((s) => s.open);
  usePaletteHotkey();
  return (
    <Providers>
      <Feeds />
      <div className="flex h-[100dvh] flex-col overflow-hidden md:min-h-[660px]">
        <TopBar view={view} />
        {view === "perps" ? <MarketStrip /> : view === "predictions" ? <EventStrip /> : null}
        <AccountBand />
        {view === "perps" && !tablet ? (
          <PhonePerps />
        ) : view === "perps" ? (
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_300px] lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_348px]">
            <main className="flex min-h-0 min-w-0 flex-col">
              <MarketHeader />
              {wide ? (
                <div className="grid min-h-0 flex-1 grid-cols-[224px_minmax(0,1fr)]">
                  <OrderBook />
                  <div className="grid min-h-0 min-w-0 border-l border-line">
                    <PriceChart />
                  </div>
                </div>
              ) : (
                <NarrowWork />
              )}
            </main>
            <aside className="flex min-h-0 flex-col overflow-y-auto border-l border-line">
              <div className="shrink-0 border-b border-line">
                <TradeTicket />
              </div>
              <div className="flex min-h-[240px] flex-1 flex-col">
                <Ledger />
              </div>
            </aside>
          </div>
        ) : view === "portfolio" ? (
          <Portfolio />
        ) : view === "leaderboard" ? (
          <Leaderboard />
        ) : (
          <PredictionsView />
        )}
        <StatusBar />
      </div>
      {palette && (view === "predictions" ? <EventPalette /> : <MarketPalette />)}
      <Toasts />
    </Providers>
  );
}
