/** APCA-W3 0.0.98G-4g lightness contrast. Signed: positive is dark text on light, negative is light on dark. */
import { THEME_CONTRAST_PAIRS, type ContrastCheck, type ThemeTokens } from "./contracts";

const TRC = 2.4;
const COEF = [0.2126729, 0.7151522, 0.072175] as const;
const NORM_BG = 0.56;
const NORM_TEXT = 0.57;
const REV_BG = 0.65;
const REV_TEXT = 0.62;
const BLACK_THRESHOLD = 0.022;
const BLACK_CLAMP = 1.414;
const SCALE = 1.14;
const OFFSET = 0.027;
const DELTA_Y_MIN = 0.0005;
const LOW_CLIP = 0.1;

export const LC_BODY = 60;
export const LC_DISPLAY = 45;

export interface Rgba { r: number; g: number; b: number; a: number }

const clamp = (n: number, max: number) => Math.min(max, Math.max(0, n));

function channel(raw: string): number {
  return clamp(raw.endsWith("%") ? (Number.parseFloat(raw) / 100) * 255 : Number.parseFloat(raw), 255);
}

function alpha(raw: string | undefined): number {
  if (raw === undefined) return 1;
  return clamp(raw.endsWith("%") ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw), 1);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    return (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255;
  };
  return [f(0), f(8), f(4)];
}

/** Parses #rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba(), hsl() and hsla(). Null when it is not a color. */
export function parseColor(input: string): Rgba | null {
  const value = input.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
    const at = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
    return { r: at(0), g: at(2), b: at(4), a: full.length === 8 ? at(6) / 255 : 1 };
  }
  const call = /^(rgb|hsl)a?\(([^()]+)\)$/.exec(value);
  if (!call?.[2]) return null;
  const parts = call[2].split(/[\s,/]+/).filter(Boolean);
  const [p0, p1, p2, p3] = parts;
  if (parts.length < 3 || parts.length > 4 || !p0 || !p1 || !p2) return null;
  if (!parts.every((p, i) => (call[1] === "hsl" && i === 0 ? /^[+-]?\d*\.?\d+(?:deg)?$/ : /^[+-]?\d*\.?\d+%?$/).test(p))) return null;
  if (call[1] === "rgb") return { r: channel(p0), g: channel(p1), b: channel(p2), a: alpha(p3) };
  const [r, g, b] = hslToRgb(Number.parseFloat(p0), clamp(Number.parseFloat(p1) / 100, 1), clamp(Number.parseFloat(p2) / 100, 1));
  return { r, g, b, a: alpha(p3) };
}

function over(top: Rgba, below: Rgba): Rgba {
  const mix = (t: number, b: number) => t * top.a + b * (1 - top.a);
  return { r: mix(top.r, below.r), g: mix(top.g, below.g), b: mix(top.b, below.b), a: 1 };
}

function luminance({ r, g, b }: Rgba): number {
  const y = (r / 255) ** TRC * COEF[0] + (g / 255) ** TRC * COEF[1] + (b / 255) ** TRC * COEF[2];
  return y > BLACK_THRESHOLD ? y : y + (BLACK_THRESHOLD - y) ** BLACK_CLAMP;
}

/** Signed Lc, about -108..106. Unreadable input scores 0, which fails every requirement. */
export function apcaContrast(fg: string, bg: string): number {
  const text = parseColor(fg);
  const ground = parseColor(bg);
  if (!text || !ground) return 0;
  const base = over(ground, { r: 255, g: 255, b: 255, a: 1 });
  const textY = luminance(over(text, base));
  const groundY = luminance(base);
  if (Math.abs(groundY - textY) < DELTA_Y_MIN) return 0;
  if (groundY > textY) {
    const sapc = (groundY ** NORM_BG - textY ** NORM_TEXT) * SCALE;
    return sapc < LOW_CLIP ? 0 : (sapc - OFFSET) * 100;
  }
  const sapc = (groundY ** REV_BG - textY ** REV_TEXT) * SCALE;
  return sapc > -LOW_CLIP ? 0 : (sapc + OFFSET) * 100;
}

/** One decimal, rounded towards zero so a failing value never displays as a passing one. */
export function roundLc(lc: number): number {
  return Math.trunc(lc * 10) / 10;
}

export function checkTheme(tokens: ThemeTokens): ContrastCheck[] {
  return THEME_CONTRAST_PAIRS.map(({ id, label, fg, bg, required }) => {
    const lc = apcaContrast(String(tokens[fg]), String(tokens[bg]));
    return { id, label, fg, bg, lc: roundLc(lc), required, pass: Math.abs(lc) >= required };
  });
}
