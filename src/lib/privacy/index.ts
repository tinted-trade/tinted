import { privacy as ringsPrivacy } from "./engine";
import { cashPrivacy } from "./cash";
import type { PrivacyBackend, PrivacyModule } from "./types";

/**
 * Which backend moves funds between the main wallet and the desk. Privacy Cash (the default) breaks the on-chain
 * link between them; Privacy Rings hides amounts but not who funded whom. NEXT_PUBLIC_TINTED_PRIVACY=rings picks
 * Rings. Both share the same desk wallet.
 */
export const privacyBackend: PrivacyBackend = process.env.NEXT_PUBLIC_TINTED_PRIVACY === "rings" ? "rings" : "cash";

export const privacy: PrivacyModule = privacyBackend === "rings" ? ringsPrivacy : cashPrivacy;

export { desk, importDeskSecret, importWalletBackup, signWireWithDesk, signWireWithMain } from "./engine";
export { rescanPrivateBalance } from "./cash";
export { fromUnits, numberToUnits, showUnits, toUnits, unitsToNumber } from "./amount";
export { PrivacyError } from "./rings";
export { unlockText } from "./vault";
export * from "./types";
