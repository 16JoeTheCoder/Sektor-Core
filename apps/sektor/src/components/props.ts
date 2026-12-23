import type { FactValue, MediaRef, SectionInstance } from "@sektor/core";
import { safeUrl } from "./markdown";

/** Section props are stored as unknown JSON. These readers give every component a safe, typed view. */
export type Json = Record<string, unknown>;

const FACT_TOKEN = /\{\{\s*facts\.([a-zA-Z][a-zA-Z0-9_]{0,63})\s*\}\}/g;

export const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
export const str = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const records = (value: unknown): Json[] => list(value).map((item) => (isRecord(item) ? item : {}));
export const hex = (value: unknown, fallback: string): string => (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback);

/** Safely resolves any remaining `{{facts.*}}` tokens against `facts` so raw template syntax never leaks. */
export function resolveFactsText(value: unknown, facts: Record<string, FactValue>): string {
  const raw = str(value);
  if (!raw || !raw.includes("{{")) return raw;
  return raw.replace(FACT_TOKEN, (_, key: string) => {
    const resolved = facts[key];
    return resolved === undefined || resolved === null ? "" : String(resolved);
  });
}

/** Resolves a brand logo fact (`logo_media_id`) into a safe image URL, or "" when unset. */
export function resolveLogoUrl(raw: unknown): string {
  const value = str(raw).trim();
  if (!value) return "";
  if (value.startsWith("/") || /^https?:\/\//i.test(value)) return safeUrl(value);
  return `/media/${encodeURIComponent(value)}`;
}

export interface LinkValue { label: string; href: string }
export function link(value: unknown, facts?: Record<string, FactValue>): LinkValue | null {
  if (!isRecord(value)) return null;
  const label = (facts ? resolveFactsText(value.label, facts) : str(value.label)).trim();
  const href = safeUrl(facts ? resolveFactsText(value.href, facts) : value.href);
  return label && href ? { label, href } : null;
}

export function media(value: unknown): MediaRef | null {
  if (!isRecord(value)) return null;
  const url = safeUrl(value.url);
  if (!url) return null;
  const num = (entry: unknown) => (typeof entry === "number" && Number.isFinite(entry) ? entry : undefined);
  return { url, alt: str(value.alt), width: num(value.width), height: num(value.height), focalX: num(value.focalX), focalY: num(value.focalY) };
}

export function focal(image: Pick<MediaRef, "focalX" | "focalY">): string {
  return `${Math.round((image.focalX ?? 0.5) * 1000) / 10}% ${Math.round((image.focalY ?? 0.5) * 1000) / 10}%`;
}

export interface SectionProps {
  section: SectionInstance;
  facts: Record<string, FactValue>;
  /** Position on the page; the first section carries the h1. */
  index: number;
  /** Adds the hooks the admin preview needs. Never true for visitors. */
  edit: boolean;
}

export function rootAttrs(section: SectionInstance, edit: boolean): Record<string, string> {
  return edit ? { id: section.id, "data-section-id": section.id, "data-section-type": section.type } : { id: section.id };
}

/** Marks an element whose whole text is the string at `pointer`, so the preview can patch it in place. */
export const textHook = (edit: boolean) => (pointer: string): Record<string, string> => (edit ? { "data-f": pointer } : {});

export function humanize(key: string): string {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function formatDate(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("en", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).format(date);
}
