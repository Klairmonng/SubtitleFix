/** Subtitle languages OpenSubtitles serves, by its language codes. */
export const LANGUAGES = [
  'af', 'sq', 'ar', 'hy', 'eu', 'be', 'bn', 'bs', 'br', 'bg', 'my', 'ca', 'zh-CN', 'zh-TW', 'hr', 'cs', 'da', 'nl',
  'en', 'eo', 'et', 'fi', 'fr', 'gl', 'ka', 'de', 'el', 'he', 'hi', 'hu', 'is', 'id', 'it', 'ja', 'kk', 'km', 'ko',
  'ku', 'lv', 'lt', 'lb', 'mk', 'ms', 'ml', 'mn', 'no', 'oc', 'fa', 'pl', 'pt-PT', 'pt-BR', 'ro', 'ru', 'sr', 'si',
  'sk', 'sl', 'es', 'sw', 'sv', 'tl', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'uz', 'vi',
];

const NAMES: Record<string, string> = { 'zh-CN': 'Chinese (simplified)', 'zh-TW': 'Chinese (traditional)' };
const names = new Intl.DisplayNames(['en'], { type: 'language' });

/** ISO-639-2 (B/T) and OpenSubtitles-v3 3-letter codes for each supported language. */
const ISO3: Record<string, readonly string[]> = {
  af: ['afr'], sq: ['sqi', 'alb'], ar: ['ara'], hy: ['hye', 'arm'], eu: ['eus', 'baq'], be: ['bel'],
  bn: ['ben'], bs: ['bos'], br: ['bre'], bg: ['bul'], my: ['mya', 'bur'], ca: ['cat'],
  'zh-CN': ['chi', 'zho', 'chs'], 'zh-TW': ['zht', 'chi', 'zho'],
  hr: ['hrv', 'scr'], cs: ['ces', 'cze'], da: ['dan'], nl: ['nld', 'dut'], en: ['eng'], eo: ['epo'],
  et: ['est'], fi: ['fin'], fr: ['fre', 'fra'], gl: ['glg'], ka: ['kat', 'geo'], de: ['ger', 'deu'],
  el: ['ell', 'gre'], he: ['heb'], hi: ['hin'], hu: ['hun'], is: ['isl', 'ice'], id: ['ind'],
  it: ['ita'], ja: ['jpn'], kk: ['kaz'], km: ['khm'], ko: ['kor'], ku: ['kur'], lv: ['lav'],
  lt: ['lit'], lb: ['ltz'], mk: ['mkd', 'mac'], ms: ['msa', 'may'], ml: ['mal'], mn: ['mon'],
  no: ['nor'], oc: ['oci'], fa: ['per', 'fas'], pl: ['pol'], 'pt-PT': ['por'], 'pt-BR': ['pob'],
  ro: ['ron', 'rum'], ru: ['rus'], sr: ['srp', 'scc'], si: ['sin'], sk: ['slk', 'slo'], sl: ['slv'],
  es: ['spa'], sw: ['swa'], sv: ['swe'], tl: ['tgl'], ta: ['tam'], te: ['tel'], th: ['tha'],
  tr: ['tur'], uk: ['ukr'], ur: ['urd'], uz: ['uzb'], vi: ['vie'],
};

/** English name of a language code, e.g. 'bg' → 'Bulgarian'. */
export function languageName(code: string): string {
  try {
    return NAMES[code] ?? names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Base 2-letter ISO-639-1 code for providers that do not distinguish regional variants ('pt-BR' → 'pt'). */
export const baseLang = (code: string): string => code.split('-')[0].toLowerCase();

/** 3-letter ISO-639-2 codes accepted for a requested language code. */
export function iso639_2Codes(code: string): readonly string[] {
  return ISO3[code] ?? ISO3[baseLang(code)] ?? [];
}

/** First requested language code matching a provider's 2- or 3-letter code, or undefined. */
export function matchRequestedLanguage(providerCode: string, requested: readonly string[]): string | undefined {
  const c = providerCode.trim().toLowerCase();
  return requested.find((r) => r.toLowerCase() === c || iso639_2Codes(r).includes(c));
}
