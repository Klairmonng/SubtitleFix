"""Language names/codes: parsing what users type, display names, file-name tags."""
from __future__ import annotations

import re
from typing import Optional

from babelfish import Language

# (code, English name, native name) - shown in the GUI, in this order.
COMMON = [
    ("en", "English", "English"),
    ("de", "German", "Deutsch"),
    ("es", "Spanish", "Español"),
    ("fr", "French", "Français"),
    ("it", "Italian", "Italiano"),
    ("pt", "Portuguese", "Português"),
    ("pt-BR", "Portuguese (Brazil)", "Português (Brasil)"),
    ("nl", "Dutch", "Nederlands"),
    ("pl", "Polish", "Polski"),
    ("tr", "Turkish", "Türkçe"),
    ("ru", "Russian", "Русский"),
    ("uk", "Ukrainian", "Українська"),
    ("cs", "Czech", "Čeština"),
    ("sk", "Slovak", "Slovenčina"),
    ("hu", "Hungarian", "Magyar"),
    ("ro", "Romanian", "Română"),
    ("bg", "Bulgarian", "Български"),
    ("hr", "Croatian", "Hrvatski"),
    ("sr", "Serbian", "Srpski"),
    ("bs", "Bosnian", "Bosanski"),
    ("sl", "Slovenian", "Slovenščina"),
    ("el", "Greek", "Ελληνικά"),
    ("sv", "Swedish", "Svenska"),
    ("da", "Danish", "Dansk"),
    ("no", "Norwegian", "Norsk"),
    ("fi", "Finnish", "Suomi"),
    ("et", "Estonian", "Eesti"),
    ("lv", "Latvian", "Latviešu"),
    ("lt", "Lithuanian", "Lietuvių"),
    ("ar", "Arabic", "العربية"),
    ("he", "Hebrew", "עברית"),
    ("fa", "Persian", "فارسی"),
    ("hi", "Hindi", "हिन्दी"),
    ("id", "Indonesian", "Bahasa Indonesia"),
    ("ms", "Malay", "Bahasa Melayu"),
    ("vi", "Vietnamese", "Tiếng Việt"),
    ("th", "Thai", "ไทย"),
    ("zh", "Chinese (Simplified)", "中文"),
    ("zh-TW", "Chinese (Traditional)", "繁體中文"),
    ("ja", "Japanese", "日本語"),
    ("ko", "Korean", "한국어"),
]

_EXTRA_NAMES = {
    # native / alternative spellings people type
    "deutsch": "de", "german": "de", "ger": "de", "deu": "de",
    "englisch": "en", "eng": "en",
    "espanol": "es", "español": "es", "castellano": "es", "spa": "es",
    "francais": "fr", "français": "fr", "fre": "fr", "fra": "fr",
    "italiano": "it", "ita": "it",
    "portugues": "pt", "português": "pt", "brazilian": "pt-BR", "portuguese (brazil)": "pt-BR", "pob": "pt-BR",
    "nederlands": "nl", "dutch": "nl", "dut": "nl", "nld": "nl",
    "polski": "pl", "türkçe": "tr", "turkce": "tr",
    "russkiy": "ru", "svenska": "sv", "dansk": "da", "norsk": "no", "suomi": "fi",
    "magyar": "hu", "cesky": "cs", "čeština": "cs", "hrvatski": "hr", "srpski": "sr",
    "romana": "ro", "română": "ro", "ellinika": "el",
    "chinese": "zh", "chs": "zh", "cht": "zh-TW", "chinese (traditional)": "zh-TW",
    "chinese (simplified)": "zh",
}


def parse_language(text: str) -> Optional[Language]:
    """Turn 'de', 'ger', 'German', 'Deutsch', 'pt-BR' ... into a babelfish Language."""
    if not text:
        return None
    t = text.strip()
    low = t.lower()
    for code, eng, native in COMMON:
        if low in (code.lower(), eng.lower(), native.lower()):
            t = code
            break
    else:
        if low in _EXTRA_NAMES:
            t = _EXTRA_NAMES[low]
    for attempt in (
        lambda: Language.fromietf(t),
        lambda: Language.fromalpha3b(t.lower()),
        lambda: Language(t.lower()),
        lambda: Language.fromname(t.title()),
    ):
        try:
            return attempt()
        except Exception:
            continue
    return None


def tag(lang: Language) -> str:
    """Short tag for file names: de, en, pt-BR, zh-TW."""
    try:
        return str(lang)  # babelfish renders IETF-ish: 'de', 'pt-BR'
    except Exception:
        return lang.alpha3


def display_name(lang: Language) -> str:
    t = tag(lang)
    for code, eng, _ in COMMON:
        if code.lower() == t.lower():
            return eng
    try:
        return lang.name
    except Exception:
        return t


def choices() -> list[str]:
    """Strings for the GUI dropdown: 'German (Deutsch) - de'."""
    out = []
    for code, eng, native in COMMON:
        label = eng if eng == native else f"{eng} ({native})"
        out.append(f"{label} - {code}")
    return out


def from_choice(label: str) -> Optional[Language]:
    m = re.search(r" - ([A-Za-z]{2,3}(?:-[A-Za-z]{2})?)\s*$", label or "")
    return parse_language(m.group(1) if m else label)


def choice_for(lang: Language) -> str:
    t = tag(lang).lower()
    for c in choices():
        if c.lower().endswith(" - " + t):
            return c
    return display_name(lang) + " - " + tag(lang)


# --- guess language from subtitle text ------------------------------------------------

_STOPWORDS = {
    "en": "the you and is to it that of what in this i'm don't not have we for your he know was",
    "de": "ich nicht das ist und sie du die der es wir was ein zu mit mir den ja aber auch",
    "es": "que de no la el es y en lo un por qué me una te los se con para está",
    "fr": "je de est pas le vous la que et un les tu à ce il en ne une qui pour",
    "it": "di che non è la il un per sono mi ti ma cosa ho lo una io questo come",
    "pt": "que não de é o a um eu você para se com uma me do isso da está os",
    "nl": "de het een ik je niet is dat van en wat we zijn heb hij maar met die",
    "pl": "nie to się jest że co na jak ja mnie mi tak do ale w go czy",
    "tr": "bir ve bu ne için mi değil da de ben sen çok var o ama gibi",
    "sv": "jag det är inte att du en och som har vad vi på med för han",
    "da": "jeg det er ikke at du en og der har hvad vi på med til han",
    "no": "jeg det er ikke at du en og som har hva vi på med til han",
    "fi": "on ei se ja että mitä mä sä hän me en oli tämä kun niin",
    "cs": "to je se na že ne jsem co jak si mi tak ale by já",
    "hu": "a az nem hogy van ez és is meg mit egy de már csak",
    "ro": "nu să de şi și e că în ce la un o mai am pe ai",
    "hr": "je da ne se to u i što sam na li mi ti smo ali",
    "id": "yang tidak aku kau ini itu dan di apa kita ke dia ada saja",
}
_STOP = {k: set(v.split()) for k, v in _STOPWORDS.items()}


def guess_text_language(text: str) -> Optional[str]:
    """Very small, dependency-free language guesser for subtitle text."""
    if not text:
        return None
    sample = text[:20000]
    # scripts first
    counts = {
        "ru": len(re.findall(r"[Ѐ-ӿ]", sample)),
        "el": len(re.findall(r"[Ͱ-Ͽ]", sample)),
        "ar": len(re.findall(r"[؀-ۿ]", sample)),
        "he": len(re.findall(r"[֐-׿]", sample)),
        "zh": len(re.findall(r"[一-鿿]", sample)),
        "ja": len(re.findall(r"[぀-ヿ]", sample)),
        "ko": len(re.findall(r"[가-힯]", sample)),
        "th": len(re.findall(r"[฀-๿]", sample)),
    }
    script, n = max(counts.items(), key=lambda kv: kv[1])
    if n > 50:
        if script == "zh" and counts["ja"] > 20:
            return "ja"
        return script
    words = re.findall(r"[^\W\d_]+(?:'[^\W\d_]+)?", sample.lower())
    if len(words) < 20:
        return None
    best, best_score = None, 0.0
    for code, stop in _STOP.items():
        score = sum(1 for w in words if w in stop) / len(words)
        if score > best_score:
            best, best_score = code, score
    return best if best_score > 0.08 else None


def same_language(a: Language, b: Language) -> bool:
    """de == de; pt == pt-BR is treated as a match only when one side has no region."""
    if a.alpha3 != b.alpha3:
        return False
    ca, cb = getattr(a, "country", None), getattr(b, "country", None)
    return ca is None or cb is None or ca == cb
