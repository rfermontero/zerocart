import shellEn from "../shell/en.json";
import shellEs from "../shell/es.json";
import catalogEn from "../sections/catalog/en.json";
import catalogEs from "../sections/catalog/es.json";
import ordersEn from "../sections/orders/en.json";
import ordersEs from "../sections/orders/es.json";
import pagesEn from "../sections/pages/en.json";
import pagesEs from "../sections/pages/es.json";
import themeEn from "../sections/theme/en.json";
import themeEs from "../sections/theme/es.json";
import paymentsEn from "../sections/payments/en.json";
import paymentsEs from "../sections/payments/es.json";
import rulesEn from "../sections/rules/en.json";
import rulesEs from "../sections/rules/es.json";
import emailsEn from "../sections/emails/en.json";
import emailsEs from "../sections/emails/es.json";
import settingsEn from "../sections/settings/en.json";
import settingsEs from "../sections/settings/es.json";

const en: Record<string, string> = Object.assign({}, shellEn, catalogEn, ordersEn, pagesEn, themeEn, paymentsEn, rulesEn, emailsEn, settingsEn);
const es: Record<string, string> = Object.assign({}, shellEs, catalogEs, ordersEs, pagesEs, themeEs, paymentsEs, rulesEs, emailsEs, settingsEs);

const dictionary = navigator.language.startsWith("es") ? es : en;

export function t(key: string): string {
  return dictionary[key] ?? en[key] ?? key;
}
