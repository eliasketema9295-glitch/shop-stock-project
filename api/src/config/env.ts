import dotenv from "dotenv";
import path from "node:path";
import { z } from "zod/v4";

// Load .env from the root folder (one folder above /api)
dotenv.config({ path: path.resolve(process.cwd(), "../.env") });
dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default("127.0.0.1"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is missing in .env"),
  API_KEY: z.string().min(8, "API_KEY must be at least 8 characters"),
});

export const env = envSchema.parse(process.env);