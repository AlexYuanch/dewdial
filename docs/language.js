// Capture the English markup once, before live readings replace its placeholders.
const textNodes = Array.from(document.querySelectorAll("[data-zh]"), node => ({
  node, en: node.textContent, zh: node.dataset.zh,
}));
const attributes = ["aria-label", "title", "content"].flatMap(name =>
  Array.from(document.querySelectorAll("[data-zh-" + name + "]"), node => ({
    node, name, en: node.getAttribute(name), zh: node.getAttribute("data-zh-" + name),
  }))
);
const storageKey = "dewdial.language";
let locale = "en";
try {
  if (localStorage.getItem(storageKey) === "zh-CN") locale = "zh-CN";
} catch { /* The page also works without browser storage. */ }

export function tr(en, zh) {
  return locale === "zh-CN" ? zh : en;
}

export function applyLanguage(choice = locale) {
  locale = choice === "zh-CN" ? "zh-CN" : "en";
  document.documentElement.lang = locale;
  for (const {node, en, zh} of textNodes) node.textContent = tr(en, zh);
  for (const {node, name, en, zh} of attributes) node.setAttribute(name, tr(en, zh));
  for (const button of document.querySelectorAll("[data-lang]")) {
    button.setAttribute("aria-pressed", String(button.dataset.lang === locale));
  }
}

export function rememberLanguage(choice) {
  applyLanguage(choice);
  try { localStorage.setItem(storageKey, locale); } catch { /* Session-only choice. */ }
}
