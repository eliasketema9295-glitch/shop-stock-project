import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { db } from "../db/index.js";
import { apiKeys } from "../db/schema.js";

function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export async function requireApiKey(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const headerKey = request.headers["x-api-key"];
  const rawKey = typeof headerKey === "string" ? headerKey.trim() : "";

  if (!rawKey) {
    return reply.code(401).send({
      error: "Unauthorized",
      message: "Missing API key in x-api-key header",
    });
  }

  const keyHash = hashApiKey(rawKey);

  const [foundKey] = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
    .limit(1);

  if (!foundKey) {
    return reply.code(401).send({
      error: "Unauthorized",
      message: "Invalid or revoked API key",
    });
  }
}