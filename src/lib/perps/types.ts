export interface MarketMeta {
  symbol: string;
  name: string;
  logoUri: string | null;
  assetClass: string | null;
  status: string;
  tickSize: number;
  baseLotsDecimals: number;
  /** USD per price tick, e.g. 0.01 */
  priceTick: number;
  priceDecimals: number;
  /** Smallest order size in base units, e.g. 0.01 SOL */
  sizeStep: number;
  sizeDecimals: number;
  maxLeverage: number;
  takerFee: number;
  makerFee: number;
  featured: boolean;
}

export interface MarketStat {
  markPrice: number;
  oraclePrice: number;
  prevDayMarkPrice: number;
  dayVolumeUsd: number;
  openInterest: number;
  fundingRate: number; // current hourly rate in percent (0.01 is 0.01%)
  midPrice?: number;
}

export type BookLevel = [price: number, size: number];

export interface Book {
  bids: BookLevel[];
  asks: BookLevel[];
  ts: number;
}

export interface TapeTrade {
  id: string;
  price: number;
  size: number;
  side: "buy" | "sell";
  ts: number;
}

export interface Candle {
  time: number; // ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type Timeframe = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";
