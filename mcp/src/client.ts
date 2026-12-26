import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Always find the root .env file relative to this file (works even inside Claude Desktop!)
const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, "../../.env") });

const API_BASE_URL = (process.env.API_BASE_URL || "http://127.0.0.1:3000").replace(
  /\/+$/,
  ""
);
const API_KEY = process.env.API_KEY || "";

export class ApiClientError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

export async function apiRequest<T>(endpoint: string, init?: RequestInit): Promise<T> {
  if (!API_KEY) {
    throw new ApiClientError(0, "API_KEY is missing in .env");
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${endpoint}`, {
      ...init,
      headers: {
        "x-api-key": API_KEY,
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiClientError(
      0,
      `Cannot reach the Shop API at ${API_BASE_URL}. Make sure 'npm run dev' is running inside /api.`
    );
  }

  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  if (!response.ok) {
    const errObj = data as { message?: string; error?: string } | null;
    const msg = errObj?.message || errObj?.error || `HTTP ${response.status}`;
    throw new ApiClientError(response.status, msg);
  }

  return data as T;
}