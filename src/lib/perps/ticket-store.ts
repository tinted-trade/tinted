"use client";

import { create } from "zustand";

export interface TicketState {
  side: "buy" | "sell";
  type: "market" | "limit";
  size: string;
  unit: "usd" | "base";
  leverage: number;
  limitPrice: string;
  tp: string;
  sl: string;
  protect: boolean;
  postOnly: boolean;
  set(p: Partial<Omit<TicketState, "set" | "setLimitFromBook">>): void;
  setLimitFromBook(price: number): void;
}

export const useTicket = create<TicketState>((set) => ({
  side: "buy",
  type: "market",
  size: "",
  unit: "usd",
  leverage: 5,
  limitPrice: "",
  tp: "",
  sl: "",
  protect: false,
  postOnly: false,
  set: (p) => set(p),
  setLimitFromBook: (price) => set({ type: "limit", limitPrice: String(price) }),
}));
