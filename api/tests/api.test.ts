import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { db, pool } from "../src/db/index.js";
import {
  apiKeys,
  categories,
  products,
  saleItems,
  sales,
  stockMovements,
  suppliers,
} from "../src/db/schema.js";

describe("Shop Stock & Sales API", () => {
  let app: FastifyInstance;
  let testCategoryId: number;
  let testSupplierId: number;
  let testProductId: number;
  const createdSaleIds: number[] = [];

  beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.ready();

    // Ensure local API key exists in api_keys
    const keyHash = createHash("sha256").update(env.API_KEY).digest("hex");
    await db
      .insert(apiKeys)
      .values({
        name: "Test Runner Key",
        keyPrefix: env.API_KEY.slice(0, 8),
        keyHash,
      })
      .onConflictDoNothing();

    // Create isolated test data so demo seed items stay untouched
    const stamp = Date.now();
    const [cat] = await db
      .insert(categories)
      .values({ name: `TestCat-${stamp}` })
      .returning();
    testCategoryId = cat.id;

    const [sup] = await db
      .insert(suppliers)
      .values({
        name: `TestSupplier-${stamp}`,
        phone: "+251900000000",
        email: `test-sup-${stamp}@example.test`,
      })
      .returning();
    testSupplierId = sup.id;

    const [prod] = await db
      .insert(products)
      .values({
        sku: `TEST-SKU-${stamp}`,
        name: "Test Test-Product",
        categoryId: testCategoryId,
        supplierId: testSupplierId,
        priceCents: 1000,
        quantity: 5,
        reorderLevel: 3,
      })
      .returning();
    testProductId = prod.id;
  });

  afterAll(async () => {
    // Clean up test rows in reverse foreign-key order
    await db.delete(stockMovements).where(eq(stockMovements.productId, testProductId));
    await db.delete(saleItems).where(eq(saleItems.productId, testProductId));
    if (createdSaleIds.length > 0) {
      await db.delete(sales).where(inArray(sales.id, createdSaleIds));
    }
    await db.delete(products).where(eq(products.id, testProductId));
    await db.delete(suppliers).where(eq(suppliers.id, testSupplierId));
    await db.delete(categories).where(eq(categories.id, testCategoryId));

    await app.close();
    await pool.end();
  });

  it("1. GET /health works without an API key", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: "ok",
      service: "shop-stock-sales-api",
    });
  });

  it("2. Rejects missing or wrong x-api-key with 401 Unauthorized", async () => {
    const missingRes = await app.inject({ method: "GET", url: "/products" });
    expect(missingRes.statusCode).toBe(401);

    const wrongRes = await app.inject({
      method: "GET",
      url: "/products",
      headers: { "x-api-key": "totally-wrong-key" },
    });
    expect(wrongRes.statusCode).toBe(401);
  });

  it("3. Lists products with a valid x-api-key", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/products",
      headers: { "x-api-key": env.API_KEY },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.pagination.total).toBeGreaterThanOrEqual(1);
  });

  it("4. Rejects invalid product input (negative price) with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/products",
      headers: { "x-api-key": env.API_KEY },
      payload: {
        sku: "BAD-SKU",
        name: "Bad Product",
        categoryId: testCategoryId,
        supplierId: testSupplierId,
        priceCents: -50,
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("5. Restock increases stock and logs a movement", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/stock/movements",
      headers: { "x-api-key": env.API_KEY },
      payload: {
        productId: testProductId,
        movementType: "in",
        quantityChange: 5,
        reason: "Automated test restock",
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.quantityAfter).toBe(10); // started at 5 + 5 = 10
  });

  it("6. Blocks sale if requested quantity exceeds stock (never negative stock)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/sales",
      headers: { "x-api-key": env.API_KEY },
      payload: {
        notes: "Too many items",
        items: [{ productId: testProductId, quantity: 99 }],
      },
    });

    expect(res.statusCode).toBe(409);

    // Confirm stock stayed at 10
    const checkRes = await app.inject({
      method: "GET",
      url: `/products/${testProductId}`,
      headers: { "x-api-key": env.API_KEY },
    });
    expect(checkRes.json().quantity).toBe(10);
  });

  it("7. Records valid sale, computes total server-side, and subtracts stock", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/sales",
      headers: { "x-api-key": env.API_KEY },
      payload: {
        notes: "Valid test sale",
        items: [{ productId: testProductId, quantity: 3 }],
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    createdSaleIds.push(body.id);

    expect(body.totalCents).toBe(3000); // 3 * 1000 cents
    expect(body.items).toHaveLength(1);

    // Confirm stock dropped from 10 to 7
    const checkRes = await app.inject({
      method: "GET",
      url: `/products/${testProductId}`,
      headers: { "x-api-key": env.API_KEY },
    });
    expect(checkRes.json().quantity).toBe(7);
  });
});