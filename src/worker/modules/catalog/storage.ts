import type { Env } from "../../env";

export const KINDS = ["original", "w480", "w960", "w1600"] as const;

export type FileMeta = { mime: string; width: number; height: number; sha256: string };

export interface ImageStorage {
  driver: "r2" | "d1";
  maxBytes: number;
  put(id: number, kind: string, meta: FileMeta, bytes: ArrayBuffer): Promise<void>;
  get(id: number, kind: string): Promise<{ mime: string; bytes: ArrayBuffer } | null>;
  delete(id: number): Promise<void>;
}

const MB = 1024 * 1024;
const key = (id: number, kind: string) => `images/${id}/${kind}`;

async function saveFile(db: D1Database, id: number, kind: string, meta: FileMeta, bytes: ArrayBuffer | null) {
  await db
    .prepare(
      "INSERT INTO image_files (image_id, kind, mime, width, height, sha256, bytes) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (image_id, kind) DO UPDATE SET mime = excluded.mime, width = excluded.width, height = excluded.height, sha256 = excluded.sha256, bytes = excluded.bytes",
    )
    .bind(id, kind, meta.mime, meta.width, meta.height, meta.sha256, bytes)
    .run();
}

function d1Storage(db: D1Database): ImageStorage {
  return {
    driver: "d1",
    maxBytes: MB,
    put: (id, kind, meta, bytes) => saveFile(db, id, kind, meta, bytes),
    async get(id, kind) {
      const row = await db
        .prepare("SELECT mime, bytes FROM image_files WHERE image_id = ? AND kind = ?")
        .bind(id, kind)
        .first<{ mime: string; bytes: ArrayBuffer | null }>();
      // D1 can return a view over a larger buffer; copy it into an exact ArrayBuffer
      return row?.bytes ? { mime: row.mime, bytes: new Uint8Array(row.bytes).buffer } : null;
    },
    async delete() {},
  };
}

function r2Storage(db: D1Database, bucket: R2Bucket): ImageStorage {
  return {
    driver: "r2",
    maxBytes: 10 * MB,
    async put(id, kind, meta, bytes) {
      await bucket.put(key(id, kind), bytes, { httpMetadata: { contentType: meta.mime } });
      await saveFile(db, id, kind, meta, null);
    },
    async get(id, kind) {
      const object = await bucket.get(key(id, kind));
      return object && { mime: object.httpMetadata?.contentType ?? "application/octet-stream", bytes: await object.arrayBuffer() };
    },
    async delete(id) {
      await bucket.delete(KINDS.map((kind) => key(id, kind)));
    },
  };
}

export function storageFor(env: Env): ImageStorage {
  return env.IMAGES ? r2Storage(env.DB, env.IMAGES) : d1Storage(env.DB);
}

// The declared Content-Type is not trusted: the first bytes must match it.
export function sniffMime(bytes: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}
