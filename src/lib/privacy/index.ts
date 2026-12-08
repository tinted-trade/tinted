import { desk } from "./desk";
import { cashPrivacy } from "./cash";
import type { PrivacyActionParams, PrivacyBackend, PrivacyModule } from "./types";

/**
 * Which backend moves funds between the main wallet and the desk. Privacy Cash (the default) breaks the on-chain
 * link between them; Privacy Rings hides amounts but not who funded whom. NEXT_PUBLIC_TINTED_PRIVACY=rings picks
 * Rings. Both share the same desk wallet.
 */
export const privacyBackend: PrivacyBackend = process.env.NEXT_PUBLIC_TINTED_PRIVACY === "rings" ? "rings" : "cash";

/** The Rings moves carry the Rings SDK (megabytes), so they load on first use. */
const rings = () => import("./engine");

const ringsPrivacy: PrivacyModule = {
  desk,
  feeNote: "Moving through the ring costs only Solana network fees; Tinted adds none. A small SOL float goes along so the desk can pay its own fees.",
  getBalances: async (params) => (await rings()).getBalances(params),
  shield: async (params: PrivacyActionParams) => (await rings()).shield(params),
  withdrawToDesk: async (params: PrivacyActionParams) => (await rings()).withdrawToDesk(params),
  returnToMain: async (params: PrivacyActionParams) => (await rings()).returnToMain(params),
  status: async () => (await rings()).status(),
};

export const privacy: PrivacyModule = privacyBackend === "rings" ? ringsPrivacy : cashPrivacy;

export { desk, importWalletBackup } from "./desk";
export { rescanPrivateBalance } from "./cash";
export { fromUnits, numberToUnits, showUnits, toUnits, unitsToNumber } from "./amount";
export { PrivacyError } from "./rings";
export { unlockText } from "./vault";
export * from "./types";
