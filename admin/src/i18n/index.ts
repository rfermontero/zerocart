import en from "./en.json";
import es from "./es.json";

const dictionaries: Record<string, Record<string, string>> = { en, es };
const lang = navigator.language.slice(0, 2);
const dictionary = dictionaries[lang] ?? en;

export function t(key: keyof typeof en): string {
  return dictionary[key] ?? en[key];
}
