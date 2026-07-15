import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  AWS_REGION: z.string().default('us-west-1'),
  S3_BUCKET: z.string().min(3),
  CLOUDFRONT_DOMAIN: z.string().optional(),
  CLOUDFRONT_KEY_PAIR_ID: z.string().optional(),
  CLOUDFRONT_PRIVATE_KEY: z.string().optional(),
  CHROMIUM_EXECUTABLE_PATH: z.string().optional(),
  ROOT_EMAIL: z.string().email().optional(),
  ROOT_PASSWORD: z.string().min(12).optional(),
});

export const env = schema.parse(process.env);
