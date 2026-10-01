/** Subtitle languages OpenSubtitles serves, by its language codes. */
export const LANGUAGES = [
  'af', 'sq', 'ar', 'hy', 'eu', 'be', 'bn', 'bs', 'br', 'bg', 'my', 'ca', 'zh-CN', 'zh-TW', 'hr', 'cs', 'da', 'nl',
  'en', 'eo', 'et', 'fi', 'fr', 'gl', 'ka', 'de', 'el', 'he', 'hi', 'hu', 'is', 'id', 'it', 'ja', 'kk', 'km', 'ko',
  'ku', 'lv', 'lt', 'lb', 'mk', 'ms', 'ml', 'mn', 'no', 'oc', 'fa', 'pl', 'pt-PT', 'pt-BR', 'ro', 'ru', 'sr', 'si',
  'sk', 'sl', 'es', 'sw', 'sv', 'tl', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'uz', 'vi',
];

const NAMES: Record<string, string> = { 'zh-CN': 'Chinese (simplified)', 'zh-TW': 'Chinese (traditional)' };
const names = new Intl.DisplayNames(['en'], { type: 'language' });

/** English name of a language code, e.g. 'bg' → 'Bulgarian'. */
export function languageName(code: string): string {
  try {
    return NAMES[code] ?? names.of(code) ?? code;
  } catch {
    return code;
  }
}
