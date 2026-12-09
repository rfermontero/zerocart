import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { t } from "../i18n";

const SIGN_IN_ERRORS = ["not_allowed", "sign_in_failed"];

export function Gate({ children }: { children: (email: string) => ComponentChildren }) {
  const [me, setMe] = useState<{ email: string } | null | undefined>(undefined);
  useEffect(() => {
    api<{ email: string }>("/api/auth/me").then(setMe, () => setMe(null));
  }, []);
  if (me === undefined) return null;
  return me ? <>{children(me.email)}</> : <Login />;
}

function Login() {
  const error = new URLSearchParams(location.search).get("error");
  return (
    <main>
      <h1>{t("shell.title")}</h1>
      {error && SIGN_IN_ERRORS.includes(error) && <p role="alert">{t(`shell.error.${error}`)}</p>}
      <a href="/api/auth/login/google">{t("shell.signInGoogle")}</a>
    </main>
  );
}

export function Header({ email }: { email: string }) {
  const logout = async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } finally {
      location.reload();
    }
  };
  return (
    <header>
      <span>{email}</span>
      <button type="button" onClick={logout}>
        {t("shell.logout")}
      </button>
    </header>
  );
}
