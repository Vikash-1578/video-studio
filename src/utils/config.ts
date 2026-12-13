import dotenv from 'dotenv';
import { envSchema, type EnvConfig } from '../../schemas/env.schema.js';

let cachedConfig: EnvConfig | null = null;
let dotenvLoaded = false;

/** Loads .env into process.env once (existing env vars win). */
export function loadDotenvOnce(): void {
  if (dotenvLoaded) return;
  dotenv.config({ quiet: true });
  dotenvLoaded = true;
}

/**
 * Loads and validates environment variables lazily.
 * Throws a descriptive Error instead of terminating the process on module import.
 */
export function getConfig(options: { reload?: boolean } = {}): EnvConfig {
  if (cachedConfig && !options.reload) {
    return cachedConfig;
  }

  if (!dotenvLoaded || options.reload) {
    dotenv.config({ quiet: true });
    dotenvLoaded = true;
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'unknown'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid or missing environment variables: ${issues}`);
  }

  cachedConfig = parsed.data;
  return cachedConfig;
}

/**
 * Lazy proxy over validated environment config so importing modules does not
 * crash in test environments or clean clones without a .env file.
 */
export const config: EnvConfig = new Proxy({} as EnvConfig, {
  get(_target, prop) {
    const resolved = getConfig();
    return Reflect.get(resolved, prop);
  },
});
