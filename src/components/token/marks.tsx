import { Mark } from "@/components/landing/Logo";

/** Official partner marks (see public/brand/partners/SOURCES.txt), full colour, on one optical size. */
const MARKS = {
  phoenix: { src: "/brand/partners/phoenix-mark.svg", ratio: 120 / 131, scale: 0.92, name: "Phoenix" },
  jupiter: { src: "/brand/partners/jupiter-mark.svg", ratio: 1, scale: 1, name: "Jupiter" },
  meteora: { src: "/brand/partners/meteora-mark.svg", ratio: 1, scale: 1.12, name: "Meteora" },
  solana: { src: "/brand/partners/solana-mark.svg", ratio: 101 / 88, scale: 0.82, name: "Solana" },
} as const;

export type PartnerId = keyof typeof MARKS;

export function PartnerMark({ id, size = 18, label = false }: { id: PartnerId; size?: number; label?: boolean }) {
  const m = MARKS[id];
  const h = Math.round(size * m.scale);
  return (
    <span className="tk-pmark" style={{ width: size, height: size }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={m.src} alt={label ? m.name : ""} height={h} width={Math.round(h * m.ratio)} loading="lazy" decoding="async" draggable={false} />
    </span>
  );
}

/** The Film T as $TINTED's mark: ember, because the token is Tinted itself. */
export function TokenMark({ size = 18, tone = "ember" }: { size?: number; tone?: "ember" | "paper" | "faint" }) {
  return (
    <span className={`tk-tmark tk-tmark-${tone}`} style={{ width: size, height: size }}>
      <Mark size={size} />
    </span>
  );
}
