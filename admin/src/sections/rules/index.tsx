import { useEffect, useState } from "preact/hooks";
import { api } from "../../api";
import { t } from "../../i18n";

const EVENTS = ["order.awaiting_payment", "order.paid", "order.needs_review", "order.shipped", "order.cancelled", "order.refunded"];
const ACTIONS = ["email", "webhook", "customer_email"];

type Rule = { id: number; event: string; action: string; config: Record<string, unknown>; respect_hours: boolean; enabled: boolean };
type Run = { id: number; order_id: number; event: string; action: string | null; status: string; attempts: number; last_error: string | null };

const emptyForm = {
  id: null as number | null,
  event: "order.paid",
  action: "email",
  to: "",
  url: "",
  subject_template: "",
  body_template: "",
  respect_hours: false,
  enabled: true,
};

function toForm(rule: Rule) {
  const c = rule.config as Record<string, string | string[]>;
  return {
    ...emptyForm,
    id: rule.id,
    event: rule.event,
    action: rule.action,
    to: ((c.to as string[]) ?? []).join(", "),
    url: (c.url as string) ?? "",
    subject_template: (c.subject_template as string) ?? "",
    body_template: (c.body_template as string) ?? "",
    respect_hours: rule.respect_hours,
    enabled: rule.enabled,
  };
}

function toBody(f: typeof emptyForm) {
  const config =
    f.action === "email"
      ? { to: f.to.split(",").map((s) => s.trim()).filter(Boolean) }
      : f.action === "webhook"
        ? { url: f.url }
        : { subject_template: f.subject_template, body_template: f.body_template };
  return { event: f.event, action: f.action, config, respect_hours: f.respect_hours, enabled: f.enabled };
}

export default function Section() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [secret, setSecret] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = async () => {
    setRules(await api<Rule[]>("/api/rules"));
    setRuns(await api<Run[]>("/api/rules/runs"));
  };
  useEffect(() => {
    load().catch(() => setMessage(t("rules.error")));
  }, []);

  const set = (key: keyof typeof emptyForm) => (e: Event) => {
    const el = e.target as HTMLInputElement;
    setForm({ ...form, [key]: el.type === "checkbox" ? el.checked : el.value });
  };

  async function save(e: Event) {
    e.preventDefault();
    try {
      const body = JSON.stringify(toBody(form));
      const saved = form.id
        ? await api<Rule & { secret?: string }>(`/api/rules/${form.id}`, { method: "PUT", body })
        : await api<Rule & { secret?: string }>("/api/rules", { method: "POST", body });
      if (saved.secret) setSecret(saved.secret);
      setForm(emptyForm);
      setMessage(t("rules.saved"));
      await load();
    } catch {
      setMessage(t("rules.error"));
    }
  }

  async function remove(rule: Rule) {
    if (!confirm(t("rules.confirm_delete"))) return;
    await api(`/api/rules/${rule.id}`, { method: "DELETE" });
    await load();
  }

  async function test(rule: Rule) {
    const res = await api<{ status: string; error?: string }>(`/api/rules/${rule.id}/test`, { method: "POST" });
    setMessage(res.status === "sent" ? t("rules.test_ok") : `${t("rules.test_failed")}: ${res.error}`);
  }

  async function retry(run: Run) {
    await api(`/api/rules/runs/${run.id}/retry`, { method: "POST" });
    await load();
  }

  return (
    <div>
      {message && <p role="status">{message}</p>}
      {secret && (
        <p>
          {t("rules.secret")} <code>{secret}</code>
        </p>
      )}
      <div class="table-wrap"><table>
          <thead>
            <tr>
              <th>{t("rules.event")}</th>
              <th>{t("rules.action")}</th>
              <th>{t("rules.enabled")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rules.map((rule) => (
              <tr key={rule.id}>
                <td>{rule.event}</td>
                <td>{rule.action}</td>
                <td><span class={`badge ${rule.enabled ? "tone-success" : ""}`}>{rule.enabled ? t("rules.enabled") : t("rules.disabled")}</span></td>
                <td class="num">
                  <div class="actions">
                    <button type="button" class="btn-ghost btn-sm" onClick={() => setForm(toForm(rule))}>{t("rules.edit")}</button>
                    <button type="button" class="btn-ghost btn-sm" onClick={() => test(rule)}>{t("rules.test")}</button>
                    <button type="button" class="btn-ghost btn-sm btn-danger" onClick={() => remove(rule)}>{t("rules.delete")}</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
      </table></div>

      <form onSubmit={save}>
        <h3>{form.id ? t("rules.edit") : t("rules.new")}</h3>
        <label>
          {t("rules.event")}{" "}
          <select value={form.event} onChange={set("event")}>
            {EVENTS.map((ev) => <option key={ev} value={ev}>{ev}</option>)}
          </select>
        </label>{" "}
        <label>
          {t("rules.action")}{" "}
          <select value={form.action} onChange={set("action")} disabled={!!form.id}>
            {ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </label>
        {form.action === "email" && (
          <p>
            <label>
              {t("rules.to")}
              <input value={form.to} onInput={set("to")} placeholder="orders@example.com, ops@example.com" />
            </label>
          </p>
        )}
        {form.action === "webhook" && (
          <p>
            <label>
              {t("rules.url")}
              <input type="url" value={form.url} onInput={set("url")} placeholder="https://" />
            </label>
          </p>
        )}
        {form.action === "customer_email" && (
          <>
            <p>
              <label>
                {t("rules.subject")}
                <input value={form.subject_template} onInput={set("subject_template")} />
              </label>
            </p>
            <p>
              <label>
                {t("rules.body")}
                <textarea value={form.body_template} onInput={set("body_template")} />
              </label>
            </p>
            <p>{t("rules.placeholders")}</p>
          </>
        )}
        <p>
          <label>
            <input type="checkbox" checked={form.respect_hours} onChange={set("respect_hours")} /> {t("rules.respect_hours")}
          </label>{" "}
          <label>
            <input type="checkbox" checked={form.enabled} onChange={set("enabled")} /> {t("rules.enabled")}
          </label>
        </p>
        <div class="actions">
          <button type="submit" class="btn-primary">{t("rules.save")}</button>
          {form.id && <button type="button" onClick={() => setForm(emptyForm)}>{t("rules.cancel")}</button>}
        </div>
      </form>

      <h3>{t("rules.runs")}</h3>
      {runs.length === 0 ? (
        <p class="empty">{t("rules.none")}</p>
      ) : (
        <div class="table-wrap"><table>
            <thead>
              <tr>
                <th>{t("rules.col.order")}</th>
                <th>{t("rules.event")}</th>
                <th>{t("rules.action")}</th>
                <th>{t("rules.col.status")}</th>
                <th>{t("rules.col.attempts")}</th>
                <th>{t("rules.col.error")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id}>
                  <td>#{run.order_id}</td>
                  <td>{run.event}</td>
                  <td>{run.action ?? "–"}</td>
                  <td>{run.status}</td>
                  <td>{run.attempts}</td>
                  <td>{run.last_error ?? ""}</td>
                  <td>{run.status === "failed" && <button type="button" class="btn-sm" onClick={() => retry(run)}>{t("rules.retry")}</button>}</td>
                </tr>
              ))}
            </tbody>
        </table></div>
      )}
    </div>
  );
}
