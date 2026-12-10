import { useEffect, useState } from "preact/hooks";
import { COLOR_KEYS, DEFAULT_BRAND, FONT_KEYS, HEADER_STYLES, type BrandInput, type HeaderStyle } from "../../../../src/shared/email-brand";
import { api } from "../../api";
import { t } from "../../i18n";

type Locale = "es" | "en";
type Template = { enabled: boolean; subject: string; body_md: string };
type Data = {
  locale: Locale;
  brand: BrandInput;
  events: Record<string, Template>;
  defaults: Record<Locale, Record<string, Template>>;
  theme_brand: BrandInput;
};
type BrandForm = { logo_url: string; colors: Record<string, string>; fonts: Record<string, string>; radius: number; header_style: HeaderStyle; footer_md: string };
type Preview = { subject: string; html: string };

const BRAND = "brand";

const brandForm = (brand: BrandInput, theme: BrandInput): BrandForm => ({
  logo_url: "logo_url" in brand ? (brand.logo_url ?? "") : (theme.logo_url ?? ""),
  colors: Object.fromEntries(COLOR_KEYS.map((k) => [k, brand.colors?.[k] ?? theme.colors?.[k] ?? DEFAULT_BRAND.colors[k]])),
  fonts: Object.fromEntries(FONT_KEYS.map((k) => [k, brand.fonts?.[k] ?? theme.fonts?.[k] ?? DEFAULT_BRAND.fonts[k]])),
  radius: brand.radius ?? theme.radius ?? DEFAULT_BRAND.radius,
  header_style: brand.header_style ?? theme.header_style ?? DEFAULT_BRAND.header_style,
  footer_md: brand.footer_md ?? theme.footer_md ?? "",
});

const unchanged = (a: Template, b: Template | undefined) => !!b && a.enabled === b.enabled && a.subject === b.subject && a.body_md === b.body_md;

export default function Section() {
  const [data, setData] = useState<Data | null>(null);
  const [locale, setLocale] = useState<Locale>("es");
  const [events, setEvents] = useState<Record<string, Template>>({});
  const [form, setForm] = useState<BrandForm | null>(null);
  const [tab, setTab] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");

  const apply = (next: Data) => {
    setData(next);
    setLocale(next.locale);
    setEvents(next.events);
    setForm(brandForm(next.brand, next.theme_brand));
    setTab((current) => current ?? Object.keys(next.events)[0]);
  };

  useEffect(() => {
    api<Data>("/api/rules/customer-emails")
      .then(apply)
      .catch(() => setMessage(t("emails.error")));
  }, []);

  if (!data || !form || !tab) return <p>{t("shell.loading")}</p>;

  const tabs = Object.keys(events);
  const template = events[tab];
  const change = (part: Partial<Template>) => setEvents({ ...events, [tab]: { ...template, ...part } });
  const setBrand = (part: Partial<BrandForm>) => setForm({ ...form, ...part });

  const brand = () => {
    const { logo_url, ...rest } = form;
    return logo_url ? { logo_url, ...rest } : rest;
  };
  const draft = () => ({ event: tab, locale, brand: brand(), template });

  const save = () =>
    api<Data>("/api/rules/customer-emails", { method: "PUT", body: JSON.stringify({ locale, brand: brand(), events }) })
      .then((saved) => {
        apply(saved);
        setMessage(t("emails.saved"));
      })
      .catch(() => setMessage(t("emails.error")));

  const test = () =>
    api<{ status: string; error?: string }>("/api/rules/customer-emails/test", { method: "POST", body: JSON.stringify(draft()) })
      .then((r) => setMessage(r.status === "sent" ? t("emails.test_ok") : `${t("emails.test_failed")}: ${r.error}`))
      .catch(() => setMessage(t("emails.error")));

  const runPreview = () =>
    api<Preview>("/api/rules/customer-emails/preview", { method: "POST", body: JSON.stringify(draft()) })
      .then(setPreview)
      .catch(() => setMessage(t("emails.error")));

  // Switching language only rewrites the messages the merchant has not edited.
  const switchLocale = (next: Locale) => {
    const from = data.defaults[locale];
    const to = data.defaults[next];
    setEvents(Object.fromEntries(Object.entries(events).map(([event, value]) => [event, unchanged(value, from[event]) ? to[event] : value])));
    setLocale(next);
  };

  const openTab = (id: string) => {
    setTab(id);
    setPreview(null);
    setMessage("");
  };

  return (
    <div>
      <section class="card">
        <p>
          <label>
            {t("emails.locale")}
            <select value={locale} onChange={(e) => switchLocale(e.currentTarget.value as Locale)}>
              <option value="es">Español</option>
              <option value="en">English</option>
            </select>
          </label>
        </p>
        <p>
          <small>{t("emails.locale_hint")}</small>
        </p>
        <div class="actions">
          <button type="button" class="btn-primary" onClick={save}>
            {t("emails.save")}
          </button>
        </div>
        {message && <p role="status">{message}</p>}
      </section>

      <nav>
        {tabs.map((id) => (
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => openTab(id)}>
            {t(`emails.event.${id}`)}
          </button>
        ))}
        <button type="button" aria-pressed={tab === BRAND} onClick={() => openTab(BRAND)}>
          {t("emails.brand")}
        </button>
      </nav>

      {tab === BRAND ? (
        <section class="card">
          <label>
            {t("emails.logo")}
            <input type="url" value={form.logo_url} placeholder="https://" onInput={(e) => setBrand({ logo_url: e.currentTarget.value })} />
          </label>
          {data.theme_brand.logo_url && (
            <div class="actions">
              <button type="button" class="btn-ghost btn-sm" onClick={() => setBrand({ logo_url: data.theme_brand.logo_url ?? "" })}>
                {t("emails.use_theme_logo")}
              </button>
            </div>
          )}
          <p>
            <small>{t("emails.logo_hint")}</small>
          </p>
          <fieldset>
            <legend>{t("emails.colors")}</legend>
            {COLOR_KEYS.map((key) => (
              <label key={key}>
                {t(`emails.color.${key}`)}
                <input type="color" value={form.colors[key]} onInput={(e) => setBrand({ colors: { ...form.colors, [key]: e.currentTarget.value } })} />
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>{t("emails.fonts")}</legend>
            {FONT_KEYS.map((key) => (
              <label key={key}>
                {t(`emails.font.${key}`)}
                <input value={form.fonts[key]} onInput={(e) => setBrand({ fonts: { ...form.fonts, [key]: e.currentTarget.value } })} />
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>{t("emails.layout")}</legend>
            <label>
              {t("emails.radius")}
              <input
                type="number"
                min={0}
                max={32}
                value={form.radius}
                onInput={(e) => Number.isInteger(e.currentTarget.valueAsNumber) && setBrand({ radius: e.currentTarget.valueAsNumber })}
              />
            </label>
            <label>
              {t("emails.header_style")}
              <select value={form.header_style} onChange={(e) => setBrand({ header_style: e.currentTarget.value as HeaderStyle })}>
                {HEADER_STYLES.map((style) => (
                  <option key={style} value={style}>
                    {style}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("emails.footer")}
              <textarea rows={4} value={form.footer_md} onInput={(e) => setBrand({ footer_md: e.currentTarget.value })} />
            </label>
          </fieldset>
        </section>
      ) : (
        <section class="card">
          <p>
            <label>
              <input type="checkbox" checked={template.enabled} onChange={(e) => change({ enabled: e.currentTarget.checked })} /> {t("emails.enabled")}
            </label>
          </p>
          <label>
            {t("emails.subject")}
            <input value={template.subject} onInput={(e) => change({ subject: e.currentTarget.value })} />
          </label>
          <label>
            {t("emails.body")}
            <textarea rows={14} value={template.body_md} onInput={(e) => change({ body_md: e.currentTarget.value })} />
          </label>
          <p>
            <small>{t("emails.variables")}</small>
          </p>
          <div class="actions">
            <button type="button" onClick={runPreview}>
              {t("emails.preview")}
            </button>
            <button type="button" class="btn-primary" onClick={test}>
              {t("emails.test")}
            </button>
          </div>
        </section>
      )}

      {preview && (
        <section class="card">
          <h2>{preview.subject}</h2>
          <iframe class="preview" sandbox="" title={t("emails.preview")} srcdoc={preview.html} />
        </section>
      )}
    </div>
  );
}
