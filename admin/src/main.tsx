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
import { Gate, Header } from "./shell";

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
  useEffect(() => {
    const onHash = () => setActive(currentSection());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  const { Component } = sections.find((s) => s.id === active)!;
  return (
    <div>
      <Header email={email} />
      <nav>
        {sections.map((s) => (
          <a key={s.id} href={`#/${s.id}`} aria-current={s.id === active ? "page" : undefined}>
            {t(s.label)}
          </a>
        ))}
      </nav>
      <main>
        <Component />
      </main>
    </div>
  );
}

render(<Gate>{(email) => <App email={email} />}</Gate>, document.getElementById("app")!);
