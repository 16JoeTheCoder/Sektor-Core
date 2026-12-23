import type { SectorCategory, SectorTier } from "@sektor/core";
import { cx } from "../ui/kit";

const CATEGORY_ACCENT: Record<SectorCategory, { c1: string; c2: string }> = {
  commerce: { c1: "var(--adm-chart-1)", c2: "var(--adm-chart-2)" },
  "lead-gen": { c1: "var(--adm-chart-3)", c2: "var(--adm-chart-1)" },
  location: { c1: "var(--adm-chart-2)", c2: "var(--adm-chart-4)" },
  content: { c1: "var(--adm-chart-5)", c2: "var(--adm-chart-2)" },
  seo: { c1: "var(--adm-chart-4)", c2: "var(--adm-chart-3)" },
  operations: { c1: "var(--adm-chart-1)", c2: "var(--adm-chart-5)" },
};

function SchematicGlyph({ slug, c1, c2 }: { slug: string; c1: string; c2: string }) {
  switch (slug) {
    case "product-catalogue":
      return (
        <g>
          {/* Structured SKU grid + stock badges */}
          <rect x="34" y="28" width="136" height="92" rx="10" fill="var(--adm-card)" stroke="var(--adm-border)" strokeWidth="1.2" />
          <rect x="46" y="40" width="54" height="7" rx="3.5" fill={c1} fillOpacity="0.9" />
          <rect x="136" y="40" width="22" height="7" rx="3.5" fill="var(--adm-success)" fillOpacity="0.7" />
          <rect x="46" y="56" width="112" height="1" fill="var(--adm-border)" />
          {[0, 1, 2].map((i) => (
            <g key={i} transform={`translate(0, ${i * 19})`}>
              <rect x="46" y="65" width="26" height="9" rx="2.5" fill="var(--adm-card-alt)" stroke="var(--adm-border)" strokeWidth="0.8" />
              <rect x="78" y="67" width={48 - i * 8} height="5" rx="2.5" fill="var(--adm-ink)" fillOpacity="0.55" />
              <rect x="138" y="66" width="20" height="7" rx="3.5" fill={i === 1 ? "var(--adm-warning)" : c2} fillOpacity="0.65" />
            </g>
          ))}
          {/* Floating SKU card */}
          <rect x="190" y="34" width="134" height="82" rx="10" fill="var(--adm-card-alt)" stroke={c1} strokeOpacity="0.5" strokeWidth="1.2" />
          <rect x="202" y="46" width="44" height="36" rx="6" fill={c1} fillOpacity="0.16" stroke={c1} strokeOpacity="0.45" />
          <path d="M214 68l10-12 10 12" fill="none" stroke={c1} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="256" y="48" width="54" height="7" rx="3.5" fill="var(--adm-ink)" fillOpacity="0.82" />
          <rect x="256" y="61" width="38" height="5" rx="2.5" fill="var(--adm-muted)" fillOpacity="0.65" />
          <rect x="256" y="73" width="46" height="8" rx="4" fill={c2} fillOpacity="0.3" />
          <rect x="202" y="94" width="110" height="8" rx="4" fill="var(--adm-border)" fillOpacity="0.7" />
        </g>
      );
    case "lead-forms":
      return (
        <g>
          {/* Inbox stream + shield */}
          <rect x="34" y="26" width="160" height="96" rx="10" fill="var(--adm-card)" stroke="var(--adm-border)" strokeWidth="1.2" />
          {[0, 1, 2].map((i) => (
            <g key={i} transform={`translate(0, ${i * 27})`}>
              <rect x="46" y="38" width="136" height="21" rx="6" fill={i === 0 ? "var(--adm-accent-soft)" : "var(--adm-card-alt)"} stroke={i === 0 ? c1 : "var(--adm-border)"} strokeWidth="0.9" />
              <circle cx="57" cy="48.5" r="3.5" fill={i === 0 ? c1 : "var(--adm-muted)"} />
              <rect x="66" y="44" width="62" height="4.5" rx="2" fill="var(--adm-ink)" fillOpacity="0.78" />
              <rect x="66" y="51" width="40" height="3" rx="1.5" fill="var(--adm-muted)" fillOpacity="0.55" />
              <rect x="150" y="44.5" width="24" height="8" rx="4" fill={i === 0 ? c1 : "var(--adm-border)"} fillOpacity="0.65" />
            </g>
          ))}
          {/* Webhook & Shield */}
          <path d="M194 74h34" stroke={c1} strokeWidth="2" strokeDasharray="4 4" />
          <rect x="228" y="40" width="96" height="68" rx="12" fill="var(--adm-card-alt)" stroke={c1} strokeOpacity="0.5" strokeWidth="1.2" />
          <path d="M276 53l18 7v12c0 12-8 20-18 24-10-4-18-12-18-24V60l18-7z" fill={c1} fillOpacity="0.18" stroke={c1} strokeWidth="1.8" />
          <path d="M269 74l5 5 10-10" fill="none" stroke={c1} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "dealer-locator":
      return (
        <g>
          {/* Coordinate grid + pins */}
          <rect x="34" y="24" width="290" height="100" rx="10" fill="var(--adm-card)" stroke="var(--adm-border)" strokeWidth="1.2" />
          {[68, 118, 168, 218, 268].map((x) => (
            <line key={x} x1={x} y1="24" x2={x} y2="124" stroke="var(--adm-border)" strokeOpacity="0.45" />
          ))}
          {[54, 84, 114].map((y) => (
            <line key={y} x1="34" y1={y} x2="324" y2={y} stroke="var(--adm-border)" strokeOpacity="0.45" />
          ))}
          <path d="M62 96 Q 130 50, 198 76 T 292 52" fill="none" stroke={c1} strokeWidth="2" strokeOpacity="0.55" />
          {[
            { x: 96, y: 74, r: 16 },
            { x: 192, y: 74, r: 22 },
            { x: 266, y: 56, r: 14 },
          ].map((p, i) => (
            <g key={i}>
              <circle cx={p.x} cy={p.y} r={p.r} fill={i === 1 ? c1 : c2} fillOpacity="0.14" />
              <circle cx={p.x} cy={p.y} r="6" fill={i === 1 ? c1 : c2} />
              <circle cx={p.x} cy={p.y} r="2.2" fill="var(--adm-card)" />
            </g>
          ))}
        </g>
      );
    case "testimonials":
      return (
        <g>
          {[0, 1].map((i) => (
            <g key={i} transform={`translate(${i * 148}, ${i * 8})`}>
              <rect x="36" y="28" width="136" height="84" rx="10" fill="var(--adm-card)" stroke={i === 0 ? c1 : "var(--adm-border)"} strokeOpacity={i === 0 ? 0.55 : 1} strokeWidth="1.2" />
              <rect x="48" y="40" width="18" height="12" rx="3" fill={c1} fillOpacity="0.24" />
              <rect x="48" y="59" width="110" height="5" rx="2.5" fill="var(--adm-ink)" fillOpacity="0.72" />
              <rect x="48" y="69" width="88" height="5" rx="2.5" fill="var(--adm-muted)" fillOpacity="0.55" />
              <circle cx="56" cy="94" r="8" fill={c2} fillOpacity="0.28" />
              <rect x="70" y="89" width="46" height="4.5" rx="2" fill="var(--adm-ink)" fillOpacity="0.65" />
              <rect x="70" y="96" width="32" height="3.5" rx="1.75" fill="var(--adm-warning)" fillOpacity="0.8" />
            </g>
          ))}
        </g>
      );
    case "faq-builder":
      return (
        <g>
          <rect x="44" y="24" width="270" height="100" rx="10" fill="var(--adm-card)" stroke="var(--adm-border)" strokeWidth="1.2" />
          <rect x="58" y="36" width="242" height="36" rx="7" fill="var(--adm-card-alt)" stroke={c1} strokeOpacity="0.5" />
          <circle cx="72" cy="49" r="5" fill={c1} />
          <rect x="84" y="46" width="128" height="5.5" rx="2.5" fill="var(--adm-ink)" fillOpacity="0.82" />
          <rect x="84" y="57" width="188" height="4" rx="2" fill="var(--adm-muted)" fillOpacity="0.6" />
          <rect x="58" y="80" width="242" height="16" rx="5" fill="var(--adm-card-alt)" />
          <rect x="70" y="86" width="144" height="4.5" rx="2" fill="var(--adm-muted)" fillOpacity="0.7" />
          <rect x="58" y="102" width="242" height="14" rx="5" fill="var(--adm-card-alt)" fillOpacity="0.7" />
          <rect x="70" y="107" width="110" height="4" rx="2" fill="var(--adm-muted)" fillOpacity="0.5" />
        </g>
      );
    case "seo-pack":
      return (
        <g>
          <rect x="34" y="26" width="152" height="96" rx="10" fill="var(--adm-card)" stroke="var(--adm-border)" strokeWidth="1.2" />
          <rect x="46" y="40" width="66" height="6" rx="3" fill={c1} fillOpacity="0.85" />
          <rect x="46" y="53" width="124" height="7" rx="3.5" fill="var(--adm-ink)" fillOpacity="0.78" />
          <rect x="46" y="66" width="110" height="4.5" rx="2" fill="var(--adm-muted)" fillOpacity="0.55" />
          <rect x="46" y="76" width="96" height="4.5" rx="2" fill="var(--adm-muted)" fillOpacity="0.45" />
          <rect x="46" y="92" width="52" height="14" rx="7" fill={c2} fillOpacity="0.22" />
          {/* JSON-LD node graph */}
          <rect x="200" y="26" width="124" height="96" rx="10" fill="var(--adm-card-alt)" stroke={c1} strokeOpacity="0.45" strokeWidth="1.2" />
          <line x1="234" y1="54" x2="290" y2="54" stroke={c1} strokeWidth="1.5" />
          <line x1="234" y1="54" x2="262" y2="96" stroke={c2} strokeWidth="1.5" />
          <line x1="290" y1="54" x2="262" y2="96" stroke="var(--adm-border)" strokeWidth="1.5" />
          <circle cx="234" cy="54" r="9" fill={c1} fillOpacity="0.25" stroke={c1} strokeWidth="1.6" />
          <circle cx="290" cy="54" r="9" fill={c2} fillOpacity="0.25" stroke={c2} strokeWidth="1.6" />
          <circle cx="262" cy="96" r="10" fill={c1} fillOpacity="0.25" stroke={c1} strokeWidth="1.6" />
        </g>
      );
    default:
      return (
        <g>
          <rect x="46" y="28" width="268" height="92" rx="12" fill="var(--adm-card)" stroke="var(--adm-border)" strokeWidth="1.2" />
          <rect x="64" y="46" width="84" height="10" rx="5" fill={c1} fillOpacity="0.8" />
          <rect x="64" y="66" width="212" height="7" rx="3.5" fill="var(--adm-ink)" fillOpacity="0.55" />
          <rect x="64" y="82" width="156" height="7" rx="3.5" fill="var(--adm-muted)" fillOpacity="0.45" />
          <circle cx="282" cy="56" r="14" fill={c2} fillOpacity="0.2" stroke={c2} strokeWidth="1.5" />
        </g>
      );
  }
}

export function SectorBannerArt({
  slug,
  category,
  tier,
  className,
}: {
  slug: string;
  category: SectorCategory;
  tier: SectorTier;
  className?: string;
}) {
  const palette = CATEGORY_ACCENT[category] ?? CATEGORY_ACCENT.commerce;
  const gradId = `sg-${slug}`;
  return (
    <div
      className={cx("relative overflow-hidden bg-well select-none", className)}
      aria-hidden
    >
      <svg viewBox="0 0 360 150" preserveAspectRatio="xMidYMid slice" className="block h-full w-full">
        <defs>
          <radialGradient id={gradId} cx="84%" cy="12%" r="78%">
            <stop offset="0%" stopColor={palette.c1} stopOpacity="0.24" />
            <stop offset="55%" stopColor={palette.c2} stopOpacity="0.08" />
            <stop offset="100%" stopColor="var(--adm-bg)" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="360" height="150" fill="var(--adm-well)" />
        <rect width="360" height="150" fill={`url(#${gradId})`} />
        {/* Crisp blueprint dots */}
        <g fill="var(--adm-border)" fillOpacity="0.55">
          {[18, 54, 90, 126, 162, 198, 234, 270, 306, 342].map((x) =>
            [16, 136].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.1" />),
          )}
        </g>
        <SchematicGlyph slug={slug} c1={palette.c1} c2={palette.c2} />
        {tier === "code" && (
          <g transform="translate(274, 122)">
            <rect width="72" height="18" rx="9" fill="var(--adm-card)" stroke={palette.c1} strokeOpacity="0.55" />
            <text x="36" y="12.5" textAnchor="middle" fill="var(--adm-ink)" fontSize="8.5" fontFamily="var(--font-mono)" fontWeight="600">
              TIER 2 API
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

export function HeroStoreBackdrop({ className }: { className?: string }) {
  return (
    <div className={cx("relative overflow-hidden select-none", className)} aria-hidden>
      <svg viewBox="0 0 420 260" className="block h-full w-full" preserveAspectRatio="xMidYMid meet">
        <defs>
          <radialGradient id="hero-glow-a" cx="72%" cy="28%" r="68%">
            <stop offset="0%" stopColor="var(--adm-accent)" stopOpacity="0.28" />
            <stop offset="60%" stopColor="var(--adm-chart-2)" stopOpacity="0.08" />
            <stop offset="100%" stopColor="var(--adm-card)" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="420" height="260" fill="url(#hero-glow-a)" />
        {/* Architectural grid lines */}
        <g stroke="var(--adm-border)" strokeOpacity="0.45" strokeWidth="1">
          {[40, 100, 160, 220, 280, 340, 400].map((x) => (
            <line key={x} x1={x} y1="0" x2={x} y2="260" />
          ))}
          {[40, 100, 160, 220].map((y) => (
            <line key={y} x1="0" y1={y} x2="420" y2={y} />
          ))}
        </g>

        {/* Main floating Product Catalogue emblem */}
        <g className="anim-float">
          <rect x="64" y="42" width="234" height="148" rx="14" fill="var(--adm-card)" stroke="var(--adm-accent)" strokeOpacity="0.55" strokeWidth="1.5" />
          <rect x="80" y="58" width="90" height="10" rx="5" fill="var(--adm-accent)" />
          <rect x="242" y="58" width="40" height="10" rx="5" fill="var(--adm-success)" fillOpacity="0.7" />
          <line x1="80" y1="80" x2="282" y2="80" stroke="var(--adm-border)" />
          {[0, 1, 2].map((row) => (
            <g key={row} transform={`translate(0, ${row * 30})`}>
              <rect x="80" y="92" width="44" height="16" rx="4" fill="var(--adm-card-alt)" stroke="var(--adm-border)" />
              <rect x="134" y="96" width={88 - row * 14} height="8" rx="4" fill="var(--adm-ink)" fillOpacity="0.72" />
              <rect x="238" y="94" width="44" height="12" rx="6" fill={row === 1 ? "var(--adm-warning)" : "var(--adm-chart-2)"} fillOpacity="0.32" />
            </g>
          ))}
        </g>

        {/* Secondary floating Sector chip 1: MCP 0 extra tools */}
        <g transform="translate(248, 166)">
          <rect width="144" height="60" rx="12" fill="var(--adm-card-alt)" stroke="var(--adm-border)" strokeWidth="1.2" />
          <circle cx="24" cy="30" r="10" fill="var(--adm-success)" fillOpacity="0.2" stroke="var(--adm-success)" strokeWidth="1.5" />
          <path d="M20 30l3 3 6-6" fill="none" stroke="var(--adm-success)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="44" y="20" width="78" height="7" rx="3.5" fill="var(--adm-ink)" fillOpacity="0.82" />
          <rect x="44" y="34" width="58" height="5" rx="2.5" fill="var(--adm-muted)" fillOpacity="0.65" />
        </g>

        {/* Secondary floating Sector chip 2: D1 Runtime */}
        <g transform="translate(24, 158)">
          <rect width="128" height="54" rx="12" fill="var(--adm-card-alt)" stroke="var(--adm-border)" strokeWidth="1.2" />
          <rect x="14" y="15" width="22" height="22" rx="6" fill="var(--adm-accent)" fillOpacity="0.2" stroke="var(--adm-accent)" />
          <rect x="46" y="18" width="66" height="6" rx="3" fill="var(--adm-ink)" fillOpacity="0.8" />
          <rect x="46" y="30" width="48" height="5" rx="2.5" fill="var(--adm-chart-2)" fillOpacity="0.85" />
        </g>
      </svg>
    </div>
  );
}
