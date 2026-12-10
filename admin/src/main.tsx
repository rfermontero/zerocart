import "./styles.css";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { t } from "./i18n";
import Catalog from "./sections/catalog";
import Orders from "./sections/orders";
import Pages from "./sections/pages";
import Theme from "./sections/theme";
import Payments from "./sections/payments";
import Rules from "./sections/rules";
import Settings from "./sections/settings";
import { Brand, Gate, Header } from "./shell";

const sections = [
  { id: "catalog", label: "nav.catalog", Component: Catalog },
  { id: "orders", label: "nav.orders", Component: Orders },
  { id: "pages", label: "nav.pages", Component: Pages },
  { id: "theme", label: "nav.theme", Component: Theme },
  { id: "payments", label: "nav.payments", Component: Payments },
  { id: "rules", label: "nav.rules", Component: Rules },
  { id: "settings", label: "nav.settings", Component: Settings },
] as const;

type SectionId = (typeof sections)[number]["id"];

function currentSection(): SectionId {
  const id = location.hash.slice(2);
  return sections.find((s) => s.id === id)?.id ?? "catalog";
}

function App({ email }: { email: string }) {
  const [active, setActive] = useState<SectionId>(currentSection);
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => {
    const onHash = () => {
      setActive(currentSection());
      setNavOpen(false);
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  const { label, Component } = sections.find((s) => s.id === active)!;
  return (
    <div class="app" data-nav={navOpen ? "open" : undefined}>
      <aside class="sidebar">
        <div class="sidebar-inner">
        <div class="sidebar-head">
          <Brand />
          <button type="button" class="btn-ghost nav-close" aria-label={t("shell.menu.close")} onClick={() => setNavOpen(false)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <nav class="nav" id="admin-nav" aria-label={t("shell.nav")}>
          {sections.map((s) => (
            <a key={s.id} href={`#/${s.id}`} aria-current={s.id === active ? "page" : undefined}>
              {t(s.label)}
            </a>
          ))}
        </nav>
        </div>
      </aside>
      <div class="workspace">
        <Header email={email} navOpen={navOpen} onMenu={() => setNavOpen(!navOpen)} />
        <main class="content">
          <header class="page-header">
            <h1>{t(label)}</h1>
          </header>
          <Component />
        </main>
      </div>
    </div>
  );
}

render(<Gate>{(email) => <App email={email} />}</Gate>, document.getElementById("app")!);
