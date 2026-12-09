export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  IMAGES?: R2Bucket;
  ACTIONS?: Queue<unknown>;
  EMAIL?: SendEmail;
  DEPLOY_HOOK_URL?: string;
  BUILD_TOKEN?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  ZC_INSECURE_SKIP_TURNSTILE?: string;
  RESEND_API_KEY?: string;
  ZC_SECRET_KEY: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  ADMIN_EMAILS: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { admin: { email: string } };
};
