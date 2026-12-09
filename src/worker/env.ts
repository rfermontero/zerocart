export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  // IMAGES: R2Bucket;                  // enabled by M3 (images on R2)
  // ACTIONS: Queue<unknown>;           // enabled by M6 (order rules)
  ZC_SECRET_KEY: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  ADMIN_EMAILS: string;
}
