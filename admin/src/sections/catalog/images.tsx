import { useEffect, useState } from "preact/hooks";
import { t } from "../../i18n";
import { call, type Image, type Variant, errorText, parse } from "./api";

const SIZES: [kind: string, width: number][] = [
  ["w480", 480],
  ["w960", 960],
  ["w1600", 1600],
];
const ORIGINAL_TYPES = ["image/png", "image/jpeg", "image/webp"];
const D1_FILE_LIMIT = 1024 * 1024;
const QUALITIES = [0.85, 0.7, 0.55];

// Steps the quality down until the file fits the limit. Never upscales: a smaller source keeps its own width.
async function encode(bitmap: ImageBitmap, width: number, height: number, limit: number): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
  for (const quality of QUALITIES) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", quality));
    if (blob?.type !== "image/webp") throw new Error(t("catalog.image.webpUnsupported"));
    if (blob.size <= limit) return blob;
  }
  throw new Error(t("catalog.image.tooBig"));
}

async function putFile(imageId: number, kind: string, body: Blob, width: number, height: number) {
  const res = await fetch(`/api/catalog/images/${imageId}/files/${kind}?width=${width}&height=${height}`, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "content-type": body.type },
    body,
  });
  await parse(res);
}

export async function uploadImage(productId: number, file: File, driver: string) {
  if (driver === "r2" && !ORIGINAL_TYPES.includes(file.type)) throw new Error(t("catalog.image.type"));
  const bitmap = await createImageBitmap(file);
  const limit = driver === "r2" ? Infinity : D1_FILE_LIMIT;
  const image = await call<{ id: number }>("POST", `/products/${productId}/images`, { alt: null });
  try {
    for (const [kind, target] of SIZES) {
      const width = Math.min(target, bitmap.width);
      const height = Math.round((bitmap.height * width) / bitmap.width);
      await putFile(image.id, kind, await encode(bitmap, width, height, limit), width, height);
    }
    if (driver === "r2") await putFile(image.id, "original", file, bitmap.width, bitmap.height);
  } catch (err) {
    await call("DELETE", `/images/${image.id}`).catch(() => {});
    throw err;
  } finally {
    bitmap.close();
  }
}

export function ProductImages({ productId, images, variants, onChange }: {
  productId: number;
  images: Image[];
  variants: Variant[];
  onChange: () => void;
}) {
  const [driver, setDriver] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    call<{ driver: string }>("GET", "/storage").then((s) => setDriver(s.driver), (e) => setError(errorText(e)));
  }, []);

  async function onFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    setBusy(true);
    setError("");
    try {
      for (const file of files) await uploadImage(productId, file, driver);
      onChange();
    } catch (err) {
      setError(errorText(err));
      onChange();
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset>
      <legend>{t("catalog.images")}</legend>
      <input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy || !driver} onChange={onFile} />
      {busy && <p>{t("catalog.image.uploading")}</p>}
      {error && <p role="alert">{error}</p>}
      {images.map((img) => (
        <ImageRow key={img.id} image={img} variants={variants} onChange={onChange} onError={setError} />
      ))}
    </fieldset>
  );
}

function ImageRow({ image, variants, onChange, onError }: {
  image: Image;
  variants: Variant[];
  onChange: () => void;
  onError: (message: string) => void;
}) {
  const [alt, setAlt] = useState(image.alt ?? "");
  const [position, setPosition] = useState(String(image.position));
  const [variantId, setVariantId] = useState(image.variant_id == null ? "" : String(image.variant_id));
  const preview = image.kinds.find((k) => k !== "original") ?? image.kinds[0];

  async function save() {
    try {
      await call("PUT", `/images/${image.id}`, {
        alt: alt || null,
        position: Number(position) || 0,
        variant_id: variantId === "" ? null : Number(variantId),
      });
      onChange();
    } catch (err) {
      onError(errorText(err));
    }
  }

  async function remove() {
    if (!confirm(t("catalog.confirmDelete"))) return;
    try {
      await call("DELETE", `/images/${image.id}`);
      onChange();
    } catch (err) {
      onError(errorText(err));
    }
  }

  return (
    <div>
      {preview && <img class="thumb" src={`/api/catalog/images/${image.id}/files/${preview}`} alt={alt} width="120" />}
      <label>
        {t("catalog.image.alt")}
        <input value={alt} onInput={(e) => setAlt(e.currentTarget.value)} />
      </label>
      <label>
        {t("catalog.image.position")}
        <input type="number" min="0" value={position} onInput={(e) => setPosition(e.currentTarget.value)} />
      </label>
      <label>
        {t("catalog.image.variant")}
        <select value={variantId} onChange={(e) => setVariantId(e.currentTarget.value)}>
          <option value="">{t("catalog.none")}</option>
          {variants.map((v) => (
            <option key={v.id} value={v.id}>{v.sku ?? `#${v.id}`}</option>
          ))}
        </select>
      </label>
      <button type="button" class="btn-primary" onClick={save}>{t("catalog.save")}</button>
      <button type="button" class="btn-danger" onClick={remove}>{t("catalog.delete")}</button>
    </div>
  );
}
