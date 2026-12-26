/** Native multi-language: localized string values inside props, resolved for one locale at render time. */
import { I18N_KEY, type LocalizedText, type Props, type SiteI18nConfig } from "./contracts";
import { escapePointer, isPlainObject } from "./patch";

/** True for `{ "$i18n": { "<code>": "…" } }` with only string entries. */
export function isLocalized(value: unknown): value is LocalizedText {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== I18N_KEY) return false;
  const map = value[I18N_KEY];
  return isPlainObject(map) && Object.values(map).every((entry) => typeof entry === "string");
}

/** Picks the text for `locale`, then the default locale, then the first non-empty entry. Plain strings pass through. */
export function resolveLocalized(value: unknown, locale: string, defaultLocale: string): unknown {
  if (!isLocalized(value)) return value;
  const map = value[I18N_KEY];
  const pick = map[locale] || map[defaultLocale];
  if (pick) return pick;
  return Object.values(map).find((entry) => entry.trim() !== "") ?? "";
}

/** Deeply resolves every localized value in props for one locale. Works for 1, 2 or N locales. */
export function resolveLocalizedProps<T>(props: T, locale: string, defaultLocale: string): T {
  const walk = (node: unknown): unknown => {
    if (isLocalized(node)) return resolveLocalized(node, locale, defaultLocale);
    if (Array.isArray(node)) return node.map(walk);
    if (isPlainObject(node)) return Object.fromEntries(Object.entries(node).map(([key, entry]) => [key, walk(entry)]));
    return node;
  };
  return walk(props) as T;
}

/** The text an editor sees for `locale` (no fallback), so the admin can show an empty box to translate. */
export function localizedText(value: unknown, locale: string, defaultLocale: string): string {
  if (typeof value === "string") return locale === defaultLocale ? value : "";
  if (!isLocalized(value)) return "";
  return value[I18N_KEY][locale] ?? "";
}

/**
 * Writes `text` for `locale`. With a single locale (or writing the default locale of a plain string) the value stays a
 * plain string; otherwise it becomes, or stays, a localized map. Empty translations are dropped.
 */
export function setLocalizedText(value: unknown, locale: string, defaultLocale: string, text: string, multi: boolean): string | LocalizedText {
  if (!multi) return text;
  const base: Record<string, string> = isLocalized(value) ? { ...value[I18N_KEY] } : typeof value === "string" && value !== "" ? { [defaultLocale]: value } : {};
  if (text === "") delete base[locale];
  else base[locale] = text;
  const codes = Object.keys(base);
  if (codes.length === 0) return "";
  if (codes.length === 1 && codes[0] === defaultLocale) return base[defaultLocale] ?? "";
  return { [I18N_KEY]: base };
}

/** Pointers of localized or plain strings that lack a translation for one of the enabled locales. */
export function missingTranslations(props: Props, config: SiteI18nConfig, basePath = ""): { path: string; locales: string[] }[] {
  if (!config.enabled || config.locales.length < 2) return [];
  const codes = config.locales.map((locale) => locale.code);
  const out: { path: string; locales: string[] }[] = [];
  const walk = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      if (node.trim() && !/^(?:https?:|\/|#|mailto:|tel:)/.test(node) && !/^#[0-9a-f]{6}$/i.test(node)) {
        const missing = codes.filter((code) => code !== config.defaultLocale);
        if (missing.length) out.push({ path, locales: missing });
      }
      return;
    }
    if (isLocalized(node)) {
      const map = node[I18N_KEY];
      const missing = codes.filter((code) => !map[code]?.trim());
      if (missing.length) out.push({ path, locales: missing });
      return;
    }
    if (Array.isArray(node)) node.forEach((entry, index) => walk(entry, `${path}/${index}`));
    else if (isPlainObject(node)) for (const [key, entry] of Object.entries(node)) walk(entry, `${path}/${escapePointer(key)}`);
  };
  walk(props, basePath);
  return out;
}

/** Resolves the visitor's locale: `?lang=`, then the `sektor_lang` cookie, then the default. Unknown codes fall back. */
export function pickLocale(config: SiteI18nConfig, query: string | null, cookie: string | null): string {
  if (!config.enabled) return config.defaultLocale;
  const known = new Set(config.locales.map((locale) => locale.code));
  for (const candidate of [query, cookie]) if (candidate && known.has(candidate)) return candidate;
  return config.defaultLocale;
}
