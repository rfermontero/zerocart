import { useEffect, useState } from "preact/hooks";
import type { Field, HomeSection, ThemeSchema } from "../../../../src/build/theme-schema";
import { api } from "../../api";
import { t } from "../../i18n";

interface ThemeData {
  schema: ThemeSchema | null;
  settings: Record<string, unknown>;
  home_sections: HomeSection[];
}

interface Status {
  configured: boolean;
  last_publish: { requested_at: number; by: string } | null;
}

function FieldInput({ field, value, onChange }: { field: Field; value: unknown; onChange: (value: unknown) => void }) {
  const fallback = field.default ?? field.options?.[0] ?? (field.type === "checkbox" ? false : field.type === "number" || field.type === "image" ? 0 : "");
  const current = value ?? fallback;
  switch (field.type) {
    case "checkbox":
      return (
        <label>
          {field.label} <input type="checkbox" checked={current as boolean} onChange={(e) => onChange(e.currentTarget.checked)} />
        </label>
      );
    case "select":
      return (
        <label>
          {field.label}{" "}
          <select value={current as string} onChange={(e) => onChange(e.currentTarget.value)}>
            {field.options?.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      );
    case "textarea":
      return (
        <label>
          {field.label} <textarea value={current as string} onInput={(e) => onChange(e.currentTarget.value)} />
        </label>
      );
    case "number":
    case "image":
      return (
        <label>
          {field.label} <input type="number" value={current as number} onInput={(e) => onChange(e.currentTarget.valueAsNumber)} />
        </label>
      );
    default:
      return (
        <label>
          {field.label}{" "}
          <input type={field.type === "color" || field.type === "url" ? field.type : "text"} value={current as string} onInput={(e) => onChange(e.currentTarget.value)} />
        </label>
      );
  }
}

export default function Section() {
  const [status, setStatus] = useState<Status | null>(null);
  const [schema, setSchema] = useState<ThemeSchema | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [sections, setSections] = useState<HomeSection[]>([]);
  const [message, setMessage] = useState("");

  const load = () =>
    Promise.all([api<Status>("/api/build/status"), api<ThemeData>("/api/build/theme")])
      .then(([s, theme]) => {
        setStatus(s);
        setSchema(theme.schema);
        setValues(theme.settings);
        setSections(theme.home_sections);
      })
      .catch(() => setMessage(t("theme.error")));
  useEffect(() => {
    load();
  }, []);

  const publish = () =>
    api("/api/build/publish", { method: "POST" })
      .then(() => {
        setMessage(t("theme.published"));
        return load();
      })
      .catch(() => setMessage(t("theme.error")));

  const save = () =>
    api("/api/build/theme-settings", { method: "PUT", body: JSON.stringify({ settings: values, home_sections: sections }) })
      .then(() => setMessage(t("theme.saved")))
      .catch(() => setMessage(t("theme.error")));

  const updateSection = (index: number, change: Partial<HomeSection>) =>
    setSections((list) => list.map((s, i) => (i === index ? { ...s, ...change } : s)));
  const moveSection = (index: number, by: number) =>
    setSections((list) => {
      const next = [...list];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });

  if (!schema) return <p>{t("theme.no_schema")}</p>;
  const sectionSchema = (type: string) => schema.sections.find((s) => s.type === type);

  return (
    <div>
      <section class="card">
        <button type="button" class="btn-primary" onClick={publish} disabled={!status?.configured}>
          {t("theme.publish")}
        </button>
        <p>{status?.configured ? t("theme.publish_hint") : t("theme.not_configured")}</p>
        <p>
          {status?.last_publish
            ? `${t("theme.last_publish")} ${new Date(status.last_publish.requested_at).toLocaleString()} · ${status.last_publish.by}`
            : t("theme.never")}
        </p>
      </section>

      <section class="card">
        <h3>{t("theme.settings")}</h3>
        {schema.settings.map((field) => (
          <p key={field.key}>
            <FieldInput field={field} value={values[field.key]} onChange={(v) => setValues({ ...values, [field.key]: v })} />
          </p>
        ))}
      </section>

      <section class="card">
        <h3>{t("theme.home")}</h3>
        {sections.map((section, index) => (
          <fieldset key={index}>
            <legend>{sectionSchema(section.type)?.label ?? section.type}</legend>
            <div class="actions">
            <select value={section.type} onChange={(e) => updateSection(index, { type: e.currentTarget.value, settings: {} })}>
              {schema.sections.map((s) => (
                <option key={s.type} value={s.type}>
                  {s.label}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => moveSection(index, -1)} disabled={index === 0}>
              {t("theme.up")}
            </button>
            <button type="button" onClick={() => moveSection(index, 1)} disabled={index === sections.length - 1}>
              {t("theme.down")}
            </button>
            <button type="button" class="btn-danger" onClick={() => setSections(sections.filter((_, i) => i !== index))}>
              {t("theme.remove")}
            </button>
            </div>
            {sectionSchema(section.type)?.settings.map((field) => (
              <p key={field.key}>
                <FieldInput
                  field={field}
                  value={section.settings[field.key]}
                  onChange={(v) => updateSection(index, { settings: { ...section.settings, [field.key]: v } })}
                />
              </p>
            ))}
          </fieldset>
        ))}
        {schema.sections.length > 0 && (
          <button type="button" onClick={() => setSections([...sections, { type: schema.sections[0].type, settings: {} }])}>
            {t("theme.add_section")}
          </button>
        )}
      </section>

      <button type="button" class="btn-primary" onClick={save}>
        {t("theme.save")}
      </button>
      <p role="status">{message}</p>
    </div>
  );
}
