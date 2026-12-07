"use client";

import dynamic from "next/dynamic";

/*
 * The Phoenix client only runs in the browser, so the live pieces load after
 * the page. Each placeholder has the final size, so nothing moves when they land.
 */
export const LivePerps = dynamic(() => import("./LivePerps").then((m) => m.LivePerps), {
  ssr: false,
  loading: () => <div className="lp lp-loading" aria-hidden="true" />,
});

export const LiveMarketList = dynamic(() => import("./LivePerps").then((m) => m.LiveMarketList), {
  ssr: false,
  loading: () => <div className="ml ml-loading" aria-hidden="true" />,
});

export const PhoenixTakerFee = dynamic(() => import("./LivePerps").then((m) => m.PhoenixTakerFee), {
  ssr: false,
  loading: () => <span className="faint">Set by Phoenix per market</span>,
});

export const LiveTape = dynamic(() => import("./LivePerps").then((m) => m.LiveTape), {
  ssr: false,
  loading: () => <div className="tp-track tp-wait" aria-hidden="true" />,
});
