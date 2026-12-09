import aviso from "./legal/es/aviso-legal.md";
import condiciones from "./legal/es/condiciones-de-venta.md";
import cookies from "./legal/es/politica-de-cookies.md";
import envios from "./legal/es/envios-y-devoluciones.md";
import privacidad from "./legal/es/politica-de-privacidad.md";

export const REVIEW_NOTE = "**Revisa este texto con un profesional antes de publicarlo.**";

export const LEGAL_PAGES = [
  { slug: "aviso-legal", title: "Aviso legal", body: aviso },
  { slug: "politica-de-privacidad", title: "Política de privacidad", body: privacidad },
  { slug: "politica-de-cookies", title: "Política de cookies", body: cookies },
  { slug: "condiciones-de-venta", title: "Condiciones de venta", body: condiciones },
  { slug: "envios-y-devoluciones", title: "Envíos y devoluciones", body: envios },
];

// Fills {{ store.<field> }} and {{ age_clause }} from the store settings. An empty field is marked, never left as a placeholder.
export function fillLegal(md: string, store: Record<string, unknown>): string {
  const ageClause =
    store.age_gate === true ? `Algunos productos tienen restricción de edad: solo podrás comprarlos si tienes ${store.min_age ?? 18} años o más.` : "";
  return md.replace(/\{\{\s*(?:store\.(\w+)|(age_clause))\s*\}\}/g, (_, field: string | undefined, clause: string | undefined) => {
    if (clause) return ageClause;
    const value = store[field!];
    return value == null || value === "" ? "[completar]" : String(value);
  });
}
