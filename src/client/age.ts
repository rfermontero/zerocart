import { isSafeTarget } from "../shared/routes";

export const AGE_KEY = "zc_age_ok";

// The build marks the html element when the store has the age gate on; a confirmed browser never sees it again.
export const gateRequired = (flag: string | undefined, stored: string | null): boolean => flag === "1" && stored === null;

export const denyTarget = (value: string | undefined): string => (value && isSafeTarget(value) ? value : "/");
