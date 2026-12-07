import { Archivo } from "next/font/google";

/**
 * One family for everything: Archivo (Omnibus-Type, SIL Open Font License),
 * variable in weight and width. Headlines use it wide, text at normal width,
 * numbers with tabular figures. Wallet addresses use the system monospace.
 * Tokens in src/styles/tokens.css read --font-archivo.
 */
export const archivo = Archivo({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-archivo",
  display: "swap",
});

export const fontVariables = archivo.variable;
