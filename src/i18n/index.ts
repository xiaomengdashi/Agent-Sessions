import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import zh from "./locales/zh.json";
import en from "./locales/en.json";

const LANGUAGE_KEY = "agent-sessions.language";

const initialLanguage = (() => {
  try {
    const stored = localStorage.getItem(LANGUAGE_KEY);
    if (stored === "zh" || stored === "en") return stored;
  } catch {
    // 读不到就按系统语言
  }
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
})();

void i18n.use(initReactI18next).init({
  resources: { zh: { translation: zh }, en: { translation: en } },
  lng: initialLanguage,
  fallbackLng: "zh",
  interpolation: { escapeValue: false },
  returnNull: false,
});

export const setLanguage = (language: "zh" | "en") => {
  void i18n.changeLanguage(language);
  try {
    localStorage.setItem(LANGUAGE_KEY, language);
  } catch {
    // 忽略
  }
};

export default i18n;
