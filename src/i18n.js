// ============================================================================
//  ModLinker - i18n (国際化) モジュール
// ============================================================================

const SUPPORTED_LOCALES = [
  { code: "ja",    name: "日本語",              flag: "🇯🇵" },
  { code: "en",    name: "English",             flag: "🇺🇸" },
  { code: "zh-CN", name: "简体中文",            flag: "🇨🇳" },
  { code: "zh-TW", name: "繁體中文",            flag: "🇹🇼" },
  { code: "ko",    name: "한국어",              flag: "🇰🇷" },
  { code: "es",    name: "Español",             flag: "🇪🇸" },
  { code: "fr",    name: "Français",            flag: "🇫🇷" },
  { code: "de",    name: "Deutsch",             flag: "🇩🇪" },
  { code: "it",    name: "Italiano",            flag: "🇮🇹" },
  { code: "pt-BR", name: "Português (Brasil)",  flag: "🇧🇷" },
  { code: "ru",    name: "Русский",             flag: "🇷🇺" },
  { code: "pl",    name: "Polski",              flag: "🇵🇱" },
  { code: "nl",    name: "Nederlands",          flag: "🇳🇱" },
  { code: "tr",    name: "Türkçe",              flag: "🇹🇷" },
  { code: "th",    name: "ภาษาไทย",             flag: "🇹🇭" },
  { code: "vi",    name: "Tiếng Việt",          flag: "🇻🇳" },
  { code: "uk",    name: "Українська",          flag: "🇺🇦" },
  { code: "cs",    name: "Čeština",             flag: "🇨🇿" },
  { code: "sv",    name: "Svenska",             flag: "🇸🇪" },
  { code: "id",    name: "Bahasa Indonesia",    flag: "🇮🇩" },
];

let currentLocale = "ja";
let dictionary = {};
let fallbackDict = {};

/**
 * BCP-47 ロケールタグを SUPPORTED_LOCALES のコードに正規化する
 */
function matchSupportedLocale(tag) {
  if (!tag || typeof tag !== "string") return null;
  const cleaned = tag.trim().replace(/_/g, "-");
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();

  // 完全一致 (大文字小文字無視)
  const exact = SUPPORTED_LOCALES.find(l => l.code.toLowerCase() === lower);
  if (exact) return exact.code;

  // 中国語 簡体字/繁体字
  if (lower.startsWith("zh")) {
    if (lower.includes("hant") || lower.includes("-tw") || lower.includes("-hk") || lower.includes("-mo")) {
      return "zh-TW";
    }
    return "zh-CN";
  }

  // ポルトガル語
  if (lower.startsWith("pt")) return "pt-BR";

  // プライマリ言語コード一致 (e.g., "ja-JP" -> "ja", "en-US" -> "en")
  const primary = lower.split("-")[0];
  const byPrimary = SUPPORTED_LOCALES.find(l => l.code.toLowerCase() === primary || l.code.toLowerCase().startsWith(primary + "-"));
  return byPrimary ? byPrimary.code : null;
}

/**
 * ユーザーが手動で言語を選択済みか (true の場合は以後 PC 言語への自動同期を行わない)
 */
function isManualLocale() {
  return localStorage.getItem("locale_manual") === "1"
    && SUPPORTED_LOCALES.some(l => l.code === localStorage.getItem("locale"));
}

/**
 * PC (OS / ブラウザ) の言語から最適なサポート言語を検出する
 */
function detectSystemLocale(osLocaleTag = null) {
  const candidates = [];
  if (osLocaleTag) candidates.push(osLocaleTag);
  if (Array.isArray(navigator.languages)) candidates.push(...navigator.languages);
  if (navigator.language) candidates.push(navigator.language);
  try {
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    if (intlLocale) candidates.push(intlLocale);
  } catch (_) { /* ignore */ }

  for (const tag of candidates) {
    const matched = matchSupportedLocale(tag);
    if (matched) return matched;
  }
  return "ja";
}

/**
 * 言語辞書を読み込む
 */
async function loadLocale(lang) {
  try {
    const resp = await fetch(`./i18n/${lang}.json`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } catch (e) {
    console.warn(`[i18n] Failed to load locale '${lang}':`, e);
    return null;
  }
}

/**
 * 言語を切り替える
 * @param {string} lang
 * @param {{ manual?: boolean }} [options] manual=true のとき手動固定し、以後のPC自動同期を停止する
 */
async function setLocale(lang, options = {}) {
  const dict = await loadLocale(lang);
  if (!dict) {
    console.warn(`[i18n] Locale '${lang}' not available, falling back to 'ja'`);
    lang = "ja";
    const fallback = await loadLocale("ja");
    if (fallback) dictionary = fallback;
  } else {
    dictionary = dict;
  }

  // フォールバック辞書（日本語）がなければ読み込む
  if (lang !== "ja" && Object.keys(fallbackDict).length === 0) {
    const fb = await loadLocale("ja");
    if (fb) fallbackDict = fb;
  }

  currentLocale = lang;
  document.documentElement.lang = lang;
  if (options.manual === true) {
    localStorage.setItem("locale_manual", "1");
    localStorage.setItem("locale", lang);
  }
  applyLocale();
  window.dispatchEvent(new CustomEvent("modlinker:locale", { detail: lang }));
}

/**
 * PCの言語に自動同期するモードへ戻す
 */
async function setAutoLocale(osLocaleTag = null) {
  localStorage.removeItem("locale_manual");
  localStorage.removeItem("locale");
  const sysLang = detectSystemLocale(osLocaleTag);
  await setLocale(sysLang, { manual: false });
  return sysLang;
}

/**
 * キーから翻訳テキストを取得
 */
function t(key, params) {
  let text = dictionary[key] || fallbackDict[key] || key;
  // パラメータ置換: {0}, {1}, ... or {name}
  if (params) {
    if (Array.isArray(params)) {
      params.forEach((val, i) => {
        text = text.replace(new RegExp(`\\{${i}\\}`, "g"), val);
      });
    } else {
      Object.entries(params).forEach(([k, v]) => {
        text = text.replace(new RegExp(`\\{${k}\\}`, "g"), v);
      });
    }
  }
  return text;
}

/**
 * DOM上のdata-i18n属性を持つ要素のテキストを一括置換
 */
function applyLocale() {
  document.querySelectorAll("[data-i18n]").forEach(el => {
    const key = el.getAttribute("data-i18n");
    const translated = t(key);
    if (translated !== key) {
      // placeholder属性の場合
      if (el.hasAttribute("data-i18n-attr")) {
        const attr = el.getAttribute("data-i18n-attr");
        el.setAttribute(attr, translated);
        if (attr === 'title' && el.hasAttribute('aria-label')) el.setAttribute('aria-label', translated);
      } else if (el.tagName === 'BUTTON') {
        const label = el.querySelector(':scope > span');
        if (label) label.innerHTML = translated;
        else {
          for (const node of [...el.childNodes]) if (node.nodeType === Node.TEXT_NODE) node.remove();
          const span = document.createElement('span');
          span.innerHTML = translated;
          el.append(span);
        }
      } else {
        el.innerHTML = translated;
      }
    }
  });
}

/**
 * 手動固定があればそれを返し、未固定ならPC言語を返す
 */
function detectLocale(osLocaleTag = null) {
  if (isManualLocale()) {
    return localStorage.getItem("locale");
  }
  return detectSystemLocale(osLocaleTag);
}

/**
 * 現在のロケールコードを返す
 */
function getCurrentLocale() {
  return currentLocale;
}

// ES Module としてエクスポートしない（グローバルに配置）
window.i18n = {
  SUPPORTED_LOCALES,
  setLocale,
  setAutoLocale,
  loadLocale,
  t,
  applyLocale,
  detectLocale,
  detectSystemLocale,
  matchSupportedLocale,
  isManualLocale,
  getCurrentLocale,
};
