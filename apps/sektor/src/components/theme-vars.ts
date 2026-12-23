import type { ThemeTokens } from "@sektor/core";

const STACKS: Record<ThemeTokens["fontBody"], string> = {
  Inter: '"Inter",system-ui,sans-serif',
  "Space Grotesk": '"Space Grotesk",system-ui,sans-serif',
  "JetBrains Mono": '"JetBrains Mono",ui-monospace,monospace',
  System: "system-ui,-apple-system,Segoe UI,sans-serif",
};
const HEX = /^#[0-9a-f]{6}$/i;
const color = (value: string, fallback: string) => (HEX.test(value) ? value : fallback);

export function isLightHex(value: string): boolean {
  const safe = color(value, "#070C17");
  const n = Number.parseInt(safe.slice(1), 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255) > 140;
}

/** Theme tokens as CSS custom properties. Shared by the public layout and the live preview. */
export function themeVars(tokens: ThemeTokens): Record<string, string> {
  const canvas = color(tokens.canvas, "#070C17");
  const surface = color(tokens.surface, "#0F1830");
  const light = isLightHex(canvas);
  return {
    "--canvas": canvas,
    "--surface": surface,
    "--ink": color(tokens.ink, "#F1F5FB"),
    "--muted": color(tokens.muted, "#B4C1D6"),
    "--accent": color(tokens.accent, "#6CB0FF"),
    "--accent-ink": color(tokens.accentInk, "#04101F"),
    "--border": color(tokens.border, "#22314F"),
    "--radius": `${Math.min(32, Math.max(0, Number(tokens.radius) || 0))}px`,
    "--font-display": STACKS[tokens.fontDisplay] ?? STACKS.System,
    "--font-body": STACKS[tokens.fontBody] ?? STACKS.System,
    "--font-mono": '"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
    "--ok": light ? "#047857" : "#34D399",
    "--ok-ink": light ? "#065F46" : "#6EE7B7",
    "--ok-bg": light ? "rgba(4, 120, 87, 0.11)" : "rgba(52, 211, 153, 0.14)",
    "--warn": light ? "#B45309" : "#FBBF24",
    "--warn-bg": light ? "rgba(180, 83, 9, 0.11)" : "rgba(251, 191, 36, 0.14)",
    "--fault": light ? "#B91C1C" : "#F87171",
    "--fault-ink": light ? "#991B1B" : "#FCA5A5",
    "--fault-bg": light ? "rgba(185, 28, 28, 0.11)" : "rgba(248, 113, 113, 0.14)",
    "--panel-bg": light
      ? "color-mix(in oklab, var(--surface) 94%, var(--canvas))"
      : "color-mix(in oklab, var(--surface) 86%, var(--canvas))",
    "--code-bg": light
      ? "color-mix(in oklab, var(--surface) 55%, var(--canvas))"
      : "color-mix(in oklab, var(--canvas) 78%, #000000)",
    "--shadow-lg": light
      ? "0 24px 60px -28px rgba(15, 23, 42, 0.18)"
      : "0 32px 72px -28px rgba(0, 0, 0, 0.65)",
    "color-scheme": light ? "light" : "dark",
  };
}
