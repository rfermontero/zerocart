import { isSafeTarget } from "../../../shared/routes";
import { fail, isObject, oneOf, slug, text } from "../catalog/validate";
import { ADMIN_PATHS } from "./urls";

const TYPES = ["url", "page", "category", "product"] as const;
const MAX_ITEMS = 50;
const MAX_MENUS = 5;

export type MenuItem = { label: string; type: (typeof TYPES)[number]; value: string };

export function parseMenus(input: unknown): Record<string, MenuItem[]> {
  if (!isObject(input)) fail("menus must be an object");
  const handles = Object.entries(input);
  if (handles.length > MAX_MENUS) fail(`at most ${MAX_MENUS} menus`);
  return Object.fromEntries(
    handles.map(([handle, items]) => {
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(handle)) fail("menu names must be lowercase letters, digits, dashes or underscores");
      if (!Array.isArray(items) || items.length > MAX_ITEMS) fail(`${handle} must be a list of at most ${MAX_ITEMS} items`);
      return [handle, items.map(parseItem)];
    }),
  );
}

function parseItem(v: unknown): MenuItem {
  if (!isObject(v)) fail("menu items must be objects");
  const type = oneOf(v.type, "type", TYPES);
  const label = text(v.label, "label", 80);
  if (type === "url") {
    const url = text(v.value, "value", 2000);
    if (!isSafeTarget(url) || ADMIN_PATHS.includes(url.split("/")[1])) fail("url values must be http(s) or single-slash paths outside the admin and API");
    return { label, type, value: url };
  }
  return { label, type, value: slug(v.value) };
}
