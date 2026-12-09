import { useState } from "preact/hooks";
import { t } from "../../i18n";
import Menus from "./menus";
import Pages from "./pages";
import Redirects from "./redirects";

const tabs = { pages: Pages, menus: Menus, redirects: Redirects } as const;

export default function Section() {
  const [tab, setTab] = useState<keyof typeof tabs>("pages");
  const Tab = tabs[tab];
  return (
    <div>
      <nav>
        {(Object.keys(tabs) as (keyof typeof tabs)[]).map((id) => (
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{t(`pages.tab.${id}`)}</button>
        ))}
      </nav>
      <Tab />
    </div>
  );
}
