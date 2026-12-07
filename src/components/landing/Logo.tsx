import { brand } from "@/brand";

/**
 * The Tinted mark (Film T): a T laid in window-film bands. The crossbar is
 * clear, the stem steps darker band by band, like tint cut into strips.
 * Drawn on a 32 unit grid; the same geometry is in public/brand/tinted-mark.svg.
 * The bands are opacity over currentColor, so the mark works in one colour.
 * Both components style themselves inline, so they work on the landing and in /trade.
 */
export const MARK_BAR = { x: 4, y: 4, width: 24, height: 6 };
export const MARK_BANDS = [0.6, 0.36, 0.2].map((opacity, i) => ({ x: 12, y: 12 + i * 6, width: 8, height: 4, opacity }));

export function Mark({ size = 20, className = "", title }: { size?: number; className?: string; title?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={className}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      style={{ display: "block", flex: "none" }}
    >
      <rect {...MARK_BAR} fill="currentColor" />
      {MARK_BANDS.map((b) => (
        <rect key={b.y} {...b} fill="currentColor" />
      ))}
    </svg>
  );
}

/**
 * The Film T as a letter: the T of Archivo SemiBold at width 118, drawn in the
 * mark's window-film bands. Font units (1000 per em), baseline at y = 0, so it
 * sits on the text baseline and takes the T's own advance.
 */
const GLYPH = {
  advance: 759,
  cap: 687,
  bar: { x: 26, y: -687, width: 708, height: 128 },
  bands: [
    { x: 307, y: -516, width: 145, height: 143, opacity: 0.6 },
    { x: 307, y: -330, width: 145, height: 143, opacity: 0.36 },
    { x: 307, y: -144, width: 145, height: 144, opacity: 0.2 },
  ],
};

function FilmT() {
  return (
    <svg
      viewBox={`0 ${-GLYPH.cap} ${GLYPH.advance} ${GLYPH.cap}`}
      aria-hidden
      style={{ display: "inline", width: `${GLYPH.advance / 1000}em`, height: `${GLYPH.cap / 1000}em`, verticalAlign: "baseline", overflow: "visible" }}
    >
      <rect {...GLYPH.bar} fill="currentColor" />
      {GLYPH.bands.map((b) => (
        <rect key={b.y} {...b} fill="currentColor" />
      ))}
    </svg>
  );
}

/**
 * The name, with its first letter as the mark: the Film T starts "Tinted".
 * The rest is live text in Archivo SemiBold, width 118. `size` is the font size in px.
 */
export function Wordmark({ className = "", size = 22 }: { className?: string; size?: number }) {
  return (
    <span
      className={className}
      role="img"
      aria-label={brand.name}
      style={{
        display: "inline-block",
        whiteSpace: "nowrap",
        lineHeight: 1,
        color: "var(--nd-text)",
        fontSize: size,
        fontFamily: "var(--nd-font)",
        fontWeight: 600,
        letterSpacing: "-0.03em",
        fontVariationSettings: '"wdth" 118',
      }}
    >
      <FilmT />
      <span style={{ marginLeft: "-0.03em" }} aria-hidden>
        {brand.name.slice(1)}
      </span>
    </span>
  );
}
