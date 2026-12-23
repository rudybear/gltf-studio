import type { SampleDescriptor } from "../../lib/starters.js";

/**
 * Small stylized SVG preview icons for the empty-project starter gallery
 * (specs/ux-shell.md UX-120, supersedes UX-119, Viewport.tsx). Inline SVG
 * (not a captured screenshot PNG) on purpose — no headless-capture build
 * step, nothing to regenerate/go-stale when either sample asset changes, and
 * it costs the bundle a few hundred bytes of JSX instead of image bytes.
 * Each is a loose, schematic caricature of its card (not a faithful render)
 * purely to give the two cards a visually distinct identity at a glance.
 */

const VIEWBOX = "0 0 96 64";

/** The preview for one starter, wherever starters are listed (gallery, project manager). */
export function StarterPreview({ starter }: { starter: SampleDescriptor["key"] }): JSX.Element {
  const Preview = PREVIEWS[starter];
  return <Preview />;
}

/**
 * UX-120: a minimal ground-plane grid with no scene content on it at all —
 * deliberately empty, matching the card's real zero-node document, unlike
 * the retired Playground card's populated-scene caricature. A faint
 * dashed-outline "add something" cube hints at `+ Add` without depicting
 * actual scene content that doesn't exist yet.
 */
export function EmptyScenePreview(): JSX.Element {
  return (
    <svg viewBox={VIEWBOX} width="96" height="64" role="img" aria-label="Empty scene preview">
      <rect x="0" y="0" width="96" height="64" rx="6" fill="var(--bg-1)" />
      {/* Ground grid, in perspective */}
      <g stroke="var(--border)" strokeWidth="1" fill="none">
        <line x1="8" y1="50" x2="88" y2="50" />
        <line x1="16" y1="42" x2="80" y2="42" />
        <line x1="24" y1="34" x2="72" y2="34" />
        <line x1="48" y1="26" x2="18" y2="50" />
        <line x1="48" y1="26" x2="34" y2="50" />
        <line x1="48" y1="26" x2="48" y2="50" />
        <line x1="48" y1="26" x2="62" y2="50" />
        <line x1="48" y1="26" x2="78" y2="50" />
      </g>
      {/* A dashed, unfilled cube outline -- the "nothing here yet, use + Add" hint */}
      <rect x="40" y="30" width="16" height="14" rx="1" fill="none" stroke="var(--border)" strokeWidth="1.5" strokeDasharray="3 2" />
    </svg>
  );
}

/**
 * UX-120's third card: a stylized bottle-and-cork caricature -- a dark
 * green body, a gold foil neck band, and a tan cork popped just clear of
 * the mouth with a couple of small "burst" flecks, hinting at the pop-the-
 * cork interaction without trying to be a faithful render of the real
 * (much more detailed) generated asset.
 */
export function ChampagnePreview(): JSX.Element {
  return (
    <svg viewBox={VIEWBOX} width="96" height="64" role="img" aria-label="Champagne preview">
      <rect x="0" y="0" width="96" height="64" rx="6" fill="var(--bg-1)" />
      {/* Bottle body */}
      <path d="M40 58 L40 30 Q40 22 44 20 L44 12 L52 12 L52 20 Q56 22 56 30 L56 58 Z" fill="#0b3d1e" />
      {/* Gold foil neck band */}
      <rect x="43" y="18" width="10" height="6" fill="#d4af37" />
      {/* Label */}
      <rect x="43" y="36" width="10" height="12" rx="1" fill="#f4f1e6" />
      {/* Popped cork, clear of the mouth */}
      <rect x="45" y="6" width="6" height="6" rx="1.5" fill="#c8a06a" />
      {/* Burst flecks */}
      <circle cx="38" cy="8" r="1.6" fill="#f4f1e6" />
      <circle cx="58" cy="6" r="1.4" fill="#f4f1e6" />
      <circle cx="50" cy="2" r="1.3" fill="#f4f1e6" />
    </svg>
  );
}

export function RacerPreview(): JSX.Element {
  return (
    <svg viewBox={VIEWBOX} width="96" height="64" role="img" aria-label="R4 Racer preview">
      <rect x="0" y="0" width="96" height="64" rx="6" fill="var(--bg-1)" />
      {/* Track ring */}
      <ellipse cx="48" cy="34" rx="38" ry="22" fill="none" stroke="var(--border)" strokeWidth="10" />
      <ellipse cx="48" cy="34" rx="38" ry="22" fill="none" stroke="#555" strokeWidth="4" strokeDasharray="3 4" />
      {/* Car */}
      <rect x="70" y="30" width="8" height="5" rx="1.5" fill="#c0453d" />
      {/* Rival */}
      <rect x="62" y="24" width="7" height="4" rx="1.5" fill="#7a7a7a" />
      {/* Steer pads */}
      <rect x="8" y="14" width="7" height="6" rx="1.5" fill="#d8a23a" />
      <rect x="8" y="44" width="7" height="6" rx="1.5" fill="#d8a23a" />
    </svg>
  );
}

/** GTF-080: a schematic of the 2.1 sample - an orange glowing cube beside a green sphere on a ground line. */
export function Gltf21Preview(): JSX.Element {
  return (
    <svg viewBox={VIEWBOX} width="96" height="64" role="img" aria-label="glTF 2.1 sample preview">
      <rect x="0" y="0" width="96" height="64" rx="6" fill="var(--bg-1)" />
      <line x1="8" y1="50" x2="88" y2="50" stroke="var(--border)" strokeWidth="1" />
      <rect x="20" y="28" width="22" height="22" rx="2" fill="#e8591a" />
      <rect x="16" y="24" width="30" height="30" rx="4" fill="none" stroke="#ffb26b" strokeWidth="1.5" strokeDasharray="3 2" />
      <circle cx="68" cy="39" r="11" fill="#33bf59" />
    </svg>
  );
}

/** UX-134: a schematic of the holiday story - a tree with its clickable star, a wrapped present and a gold marker. */
export function UnwrappedPreview(): JSX.Element {
  return (
    <svg viewBox={VIEWBOX} width="96" height="64" role="img" aria-label="glTF 2026, unwrapped preview">
      <rect x="0" y="0" width="96" height="64" rx="6" fill="var(--bg-1)" />
      <line x1="8" y1="54" x2="88" y2="54" stroke="var(--border)" strokeWidth="1" />
      {/* Tree */}
      <path d="M60 12 L70 28 L65 28 L75 40 L68 40 L79 50 L41 50 L52 40 L45 40 L55 28 L50 28 Z" fill="#1f6b3a" />
      <rect x="57" y="50" width="6" height="4" fill="#6b4a2b" />
      {/* Star */}
      <path d="M60 4 L62.2 9.4 L68 9.8 L63.6 13.6 L65 19.2 L60 16.2 L55 19.2 L56.4 13.6 L52 9.8 L57.8 9.4 Z" fill="#d4af37" />
      {/* Present */}
      <rect x="16" y="38" width="20" height="16" rx="1" fill="#c0453d" />
      <rect x="24" y="38" width="4" height="16" fill="#f4f1e6" />
      <path d="M26 38 Q18 28 20 37 M26 38 Q34 28 32 37" fill="none" stroke="#f4f1e6" strokeWidth="2" />
      {/* Gold marker */}
      <circle cx="26" cy="20" r="4" fill="#d4af37" />
    </svg>
  );
}

const PREVIEWS: Record<SampleDescriptor["key"], () => JSX.Element> = {
  empty: EmptyScenePreview,
  racer: RacerPreview,
  champagne: ChampagnePreview,
  gltf21: Gltf21Preview,
  unwrapped: UnwrappedPreview
};
