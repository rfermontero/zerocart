import { renderMarkdown } from "../../../shared/markdown";
import { array, bool, fail, int, text } from "../checkout/validate";

export { escapeHtml } from "../../../shared/markdown";

export type ManualMethod = {
  id: string;
  name: string;
  instructions_md: string;
  surcharge_cents: number;
  enabled: boolean;
};

export function parseManualMethods(input: unknown): ManualMethod[] {
  const methods = array(input, 20, "methods").map((m) => {
    const o = (m ?? {}) as Record<string, unknown>;
    const id = text(o.id, 1, 40, "id");
    if (!/^[a-z0-9-]+$/.test(id)) fail("id must be lowercase letters, digits or dashes");
    return {
      id,
      name: text(o.name, 1, 80, "name"),
      instructions_md: text(o.instructions_md ?? "", 0, 5000, "instructions_md"),
      surcharge_cents: int(o.surcharge_cents, 0, 100000, "surcharge_cents"),
      enabled: bool(o.enabled, "enabled"),
    };
  });
  if (new Set(methods.map((m) => m.id)).size !== methods.length) fail("method ids must be unique");
  return methods;
}

// Order variables are exposed as {{ order.<name> }}.
export function renderInstructions(md: string, vars: Record<string, string>): string {
  return renderMarkdown(md, Object.fromEntries(Object.entries(vars).map(([k, v]) => [`order.${k}`, v])));
}
