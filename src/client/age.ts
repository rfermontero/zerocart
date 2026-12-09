import { isSafeTarget } from "../shared/routes";

export const AGE_KEY = "zc_age_ok";

// The build marks the html element when the store has the age gate on; a confirmed browser never sees it again.
export const gateRequired = (flag: string | undefined, stored: string | null): boolean => flag === "1" && stored === null;

export const denyTarget = (value: string | undefined): string => (value && isSafeTarget(value) ? value : "/");

// Storage can be blocked (Safari private mode, sandboxed frames): then the visitor is not remembered, and the gate still closes on this page.
export function storedAge(storage: () => Storage): string | null {
  try {
    return storage().getItem(AGE_KEY);
  } catch {
    return null;
  }
}

export function rememberAge(storage: () => Storage): void {
  try {
    storage().setItem(AGE_KEY, "1");
  } catch {
    // Blocked storage: the gate closes for this page view only.
  }
}
