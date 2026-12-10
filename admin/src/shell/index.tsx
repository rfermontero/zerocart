import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { t } from "../i18n";

const SIGN_IN_ERRORS = ["not_allowed", "sign_in_failed"];

export function Gate({ children }: { children: (email: string) => ComponentChildren }) {
  const [me, setMe] = useState<{ email: string } | null | undefined>(undefined);
  useEffect(() => {
    api<{ email: string }>("/api/auth/me").then(setMe, () => setMe(null));
  }, []);
  if (me === undefined) return <main class="login"><Loading /></main>;
  return me ? <>{children(me.email)}</> : <Login />;
}

export function Loading() {
  return (
    <div class="loading" aria-live="polite">
      <span class="spinner" aria-hidden="true" />
      {t("shell.loading")}
    </div>
  );
}

export function BrandMark() {
  return (
    <svg class="brand-mark" viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" rx="6" />
      <path d="M7 8h10l-10 8h10" />
    </svg>
  );
}

export function Brand() {
  return (
    <span class="brand">
      <BrandMark />
      Zerocart
    </span>
  );
}

function Login() {
  const error = new URLSearchParams(location.search).get("error");
  return (
    <main class="login">
      <div class="login-card">
        <BrandMark />
        <h1>{t("shell.title")}</h1>
        {error && SIGN_IN_ERRORS.includes(error) && <p role="alert">{t(`shell.error.${error}`)}</p>}
        <a class="btn btn-primary" href="/api/auth/login/google">
          {t("shell.signInGoogle")}
        </a>
      </div>
    </main>
  );
}

export function Header({ email, navOpen, menuRef, onMenu }: { email: string; navOpen: boolean; menuRef: RefObject<HTMLButtonElement>; onMenu: () => void }) {
  const logout = async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } finally {
      location.reload();
    }
  };
  return (
    <header class="topbar">
      <button ref={menuRef} type="button" class="btn-ghost menu-button" aria-controls="admin-nav" aria-expanded={navOpen} onClick={onMenu}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
        {t("shell.menu")}
      </button>
      <span class="account">{email}</span>
      <button type="button" class="btn-ghost" onClick={logout}>
        {t("shell.logout")}
      </button>
    </header>
  );
}
