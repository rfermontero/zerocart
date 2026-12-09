import { useState } from "preact/hooks";
import { t } from "../../i18n";
import { CategoriesView } from "./categories";
import ProductsView from "./products";

export default function Section() {
  const [tab, setTab] = useState<"products" | "categories">("products");
  return (
    <div>
      <nav>
        <button type="button" aria-pressed={tab === "products"} onClick={() => setTab("products")}>{t("catalog.tab.products")}</button>
        <button type="button" aria-pressed={tab === "categories"} onClick={() => setTab("categories")}>{t("catalog.tab.categories")}</button>
      </nav>
      {tab === "products" ? <ProductsView /> : <CategoriesView />}
    </div>
  );
}
