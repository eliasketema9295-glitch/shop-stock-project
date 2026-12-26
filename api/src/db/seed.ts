import { createHash } from "node:crypto";
import { faker } from "@faker-js/faker";
import { eq, sql } from "drizzle-orm";
import { env } from "../config/env.js";
import { db, pool } from "./index.js";
import {
  apiKeys,
  categories,
  products,
  saleItems,
  sales,
  stockMovements,
  suppliers,
} from "./schema.js";

function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

async function seed() {
  // Use a fixed seed so fake demo data stays neat and consistent
  faker.seed(2026);

  console.log("Seeding Shop Stock & Sales database with fake data...");

  await db.transaction(async (tx) => {
    // 1. Clear old demo rows so `npm run seed` can be re-run cleanly anytime
    await tx.execute(
      sql`TRUNCATE TABLE sale_items, stock_movements, sales, products, suppliers, categories, api_keys RESTART IDENTITY CASCADE`
    );

    // 2. Seed hashed API key (from your local .env)
    await tx.insert(apiKeys).values({
      name: "Local Development & MCP Key",
      keyPrefix: env.API_KEY.slice(0, 8),
      keyHash: hashApiKey(env.API_KEY),
    });

    // 3. Seed 4 Categories
    const insertedCategories = await tx
      .insert(categories)
      .values([
        { name: "Beverages" },
        { name: "Snacks" },
        { name: "Household" },
        { name: "Stationery" },
      ])
      .returning();

    // 4. Seed 4 Fake Suppliers (generated with Faker)
    const insertedSuppliers = await tx
      .insert(suppliers)
      .values(
        Array.from({ length: 4 }, (_, index) => ({
          name: faker.company.name(),
          phone: faker.phone.number({ style: "international" }),
          email: `supplier${index + 1}@example.test`,
        }))
      )
      .returning();

    // 5. Seed 10 Realistic Shop Products (some healthy stock, 3 low stock!)
    const productTemplates = [
      { name: "Roasted Coffee Beans 500g", cat: 0, priceCents: 45000, qty: 30, reorder: 8 },
      { name: "Bottled Mineral Water 1L", cat: 0, priceCents: 3500, qty: 80, reorder: 15 },
      { name: "Green Tea Box (25 bags)", cat: 0, priceCents: 18000, qty: 4, reorder: 6 }, // Low stock!
      { name: "Salted Peanuts Pack", cat: 1, priceCents: 6500, qty: 40, reorder: 10 },
      { name: "Dark Chocolate Bar", cat: 1, priceCents: 14000, qty: 3, reorder: 5 }, // Low stock!
      { name: "Butter Biscuits Pack", cat: 1, priceCents: 9500, qty: 25, reorder: 8 },
      { name: "Dishwashing Liquid 750ml", cat: 2, priceCents: 19500, qty: 18, reorder: 5 },
      { name: "Laundry Soap Bar", cat: 2, priceCents: 7500, qty: 2, reorder: 10 }, // Low stock!
      { name: "A4 Ruled Notebook", cat: 3, priceCents: 12000, qty: 45, reorder: 10 },
      { name: "Blue Ballpoint Pen (Pack of 5)", cat: 3, priceCents: 8500, qty: 35, reorder: 10 },
    ];

    const insertedProducts = await tx
      .insert(products)
      .values(
        productTemplates.map((item, idx) => ({
          sku: `SKU-${1001 + idx}`,
          name: item.name,
          categoryId: insertedCategories[item.cat].id,
          supplierId: insertedSuppliers[idx % insertedSuppliers.length].id,
          priceCents: item.priceCents,
          quantity: item.qty,
          reorderLevel: item.reorder,
          isActive: true,
        }))
      )
      .returning();

    // 6. Record initial "in" stock movements for every product
    await tx.insert(stockMovements).values(
      insertedProducts.map((p) => ({
        productId: p.id,
        movementType: "in" as const,
        quantityChange: p.quantity,
        quantityAfter: p.quantity,
        reason: "Initial opening stock (seed)",
      }))
    );

    // 7. Record 2 sample sales so sales reports have data right away
    const sampleSales = [
      {
        notes: "Walk-in morning customer",
        lines: [
          { productIndex: 0, qty: 2 },
          { productIndex: 1, qty: 5 },
        ],
      },
      {
        notes: "Office stationery order",
        lines: [
          { productIndex: 8, qty: 4 },
          { productIndex: 9, qty: 3 },
        ],
      },
    ];

    for (const sample of sampleSales) {
      let totalCents = 0;
      const preparedLines = sample.lines.map((line) => {
        const prod = insertedProducts[line.productIndex];
        const lineTotal = prod.priceCents * line.qty;
        totalCents += lineTotal;
        return { prod, qty: line.qty, lineTotal };
      });

      const [createdSale] = await tx
        .insert(sales)
        .values({ totalCents, notes: sample.notes })
        .returning();

      for (const line of preparedLines) {
        await tx.insert(saleItems).values({
          saleId: createdSale.id,
          productId: line.prod.id,
          quantity: line.qty,
          unitPriceCents: line.prod.priceCents,
          lineTotalCents: line.lineTotal,
        });

        const newQty = line.prod.quantity - line.qty;
        line.prod.quantity = newQty;

        await tx
          .update(products)
          .set({ quantity: newQty })
          .where(eq(products.id, line.prod.id));

        await tx.insert(stockMovements).values({
          productId: line.prod.id,
          saleId: createdSale.id,
          movementType: "out",
          quantityChange: -line.qty,
          quantityAfter: newQty,
          reason: `Sale #${createdSale.id}`,
        });
      }
    }
  });

  console.log("Seed completed successfully!");
}

seed()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });