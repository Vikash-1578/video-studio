import dotenv from 'dotenv';
import { envSchema, type EnvConfig } from '../../schemas/env.schema.js';
import { logger } from './logger.js';

dotenv.config();

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((issue) => ({
    variable: issue.path.join('.') || 'unknown',
    message: issue.message,
  }));

  logger.error({ issues }, 'Invalid or missing environment variables. Exiting.');
  process.exit(1);
}

export const config: EnvConfig = parsed.data;
