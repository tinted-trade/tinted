import type { Metadata } from "next";
import { tradeMeta } from "../meta";

export const metadata: Metadata = tradeMeta("Predictions", "/trade/predictions");

export default function PredictionsPage() {
  return null;
}
