/**
 * Contract between the terminal UI and the predictions module (Jupiter
 * prediction markets).
 *
 * The UI only imports from "@/lib/predictions", which must export
 * `predictions: PredictionsModule` (see the bottom of this file).
 *
 * Prices are probabilities in USD per contract, 0..1 (0.62 = 62c).
 * Amounts are plain numbers in UI units (USDC), never atoms.
 * Network calls that need an API key must go through a Next.js route in
 * src/app/api/** so the key stays on the server.
 */
import type {
  Connection,
  PublicKey,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";

export type PredictionSide = "yes" | "no";

export interface PredictionMarket {
  id: string;
  /** Outcome label inside the event, e.g. "Above 100k" or the event title for binary events. */
  title: string;
  status: "open" | "closed" | "resolved";
  yesPrice: number | null;
  noPrice: number | null;
  volumeUsd?: number | null;
  closeTime?: number | null; // ms
  result?: PredictionSide | null;
}

export interface PredictionEvent {
  id: string;
  title: string;
  category?: string | null;
  imageUrl?: string | null;
  closeTime?: number | null; // ms
  volumeUsd?: number | null;
  markets: PredictionMarket[];
}

export interface PredictionPosition {
  id: string;
  marketId: string;
  eventTitle: string;
  marketTitle: string;
  side: PredictionSide;
  contracts: number;
  avgPrice: number | null;
  markPrice: number | null;
  valueUsd: number | null;
  pnlUsd: number | null;
  /** True when the market resolved and the position can be claimed. */
  claimable?: boolean;
  /** What the contracts cost, fees not included. */
  costUsd?: number | null;
  /** Fees paid on the buys. */
  feesUsd?: number | null;
  /** What the position pays if it wins: 1 USDC per contract. */
  payoutUsd?: number | null;
  eventId?: string | null;
  imageUrl?: string | null;
  /** When the market closes or settles, ms. */
  closeTime?: number | null;
  /** The market's state: still trading, closed and waiting, or resolved. */
  marketStatus?: "open" | "closed" | "resolved";
  result?: PredictionSide | null;
  openedAt?: number | null;
}

/** Anything that can sign: the desk wallet signer or the main wallet. */
export interface PredictionSigner {
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
}

export interface PredictionQuote {
  /** Contracts received for the spend, after fees. */
  contracts: number;
  avgPrice: number;
  /** The exchange's fee on the order. */
  feeUsd?: number | null;
  /** The part of the amount that goes to the order; the rest is Tinted's fee. */
  orderUsd?: number;
  /** Tinted's fee, charged on what fills (src/lib/fees.ts). */
  tintedFeeUsd?: number;
}

export interface PredictionsModule {
  listEvents(params?: {
    category?: string;
    query?: string;
    limit?: number;
  }): Promise<PredictionEvent[]>;
  categories?(): Promise<string[]>;
  getPositions(owner: string): Promise<PredictionPosition[]>;
  quote?(params: {
    marketId: string;
    side: PredictionSide;
    amountUsdc: number;
    /**
     * Optional. A wallet holding at least the amount in USDC: Jupiter then builds the real order and the quote is
     * exact. Without it (or when that wallet cannot fund it) the quote is estimated from the price and fee schedule.
     */
    owner?: string;
  }): Promise<PredictionQuote>;
  /** Builds, signs with the signer and sends. Returns the signature. */
  buy(params: {
    connection: Connection;
    signer: PredictionSigner;
    marketId: string;
    side: PredictionSide;
    amountUsdc: number;
  }): Promise<{ signature: string }>;
  /** Sells (closes) a position, or claims it when resolved. */
  sell(params: {
    connection: Connection;
    signer: PredictionSigner;
    position: PredictionPosition;
  }): Promise<{ signature: string }>;

  /* Optional extras implemented by the predictions module. */
  /** One event with its markets. */
  getEvent?(eventId: string): Promise<PredictionEvent>;
  /** Fresh prices for one market. */
  getMarket?(marketId: string): Promise<PredictionMarket>;
  /** Depth per side: [price 0..1, contracts] levels, best first. */
  getOrderbook?(marketId: string): Promise<{ yes: [number, number][]; no: [number, number][] } | null>;
  /** Whether Jupiter accepts orders right now. */
  tradingActive?(): Promise<boolean>;
}

/*
 * src/lib/predictions/index.ts must export:
 *
 *   export const predictions: PredictionsModule;
 *   export * from "./types";
 */
