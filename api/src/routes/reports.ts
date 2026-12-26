import { and, asc, count, desc, eq, gte, lte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod/v4";
import { db } from "../db/index.js";
import { categories, products, saleItems, sales, suppliers } from "../db/schema.js";

const errorSchema = z.object({
  error: z.string(),
  message: z.string(),
});

export async function reportRoutes(app: FastifyInstance) {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // GET /reports/low-stock — products that need restocking
  typedApp.route({
    method: "GET",
    url: "/reports/low-stock",
    schema: {
      description: "List active products whose quantity is at or below reorderLevel",
      tags: ["Reports"],
      response: {
        200: z.object({
          totalLowStock: z.number(),
          items: z.array(
            z.object({
              id: z.number(),
              sku: z.string(),
              name: z.string(),
              categoryName: z.string(),
              supplierName: z.string(),
              supplierPhone: z.string(),
              quantity: z.number(),
              reorderLevel: z.number(),
              shortfall: z.number(),
            })
          ),
        }),
        401: errorSchema,
      },
    },
    handler: async () => {
      const rows = await db
        .select({
          id: products.id,
          sku: products.sku,
          name: products.name,
          categoryName: categories.name,
          supplierName: suppliers.name,
          supplierPhone: suppliers.phone,
          quantity: products.quantity,
          reorderLevel: products.reorderLevel,
        })
        .from(products)
        .innerJoin(categories, eq(products.categoryId, categories.id))
        .innerJoin(suppliers, eq(products.supplierId, suppliers.id))
        .where(
          and(
            eq(products.isActive, true),
            lte(products.quantity, products.reorderLevel)
          )
        )
        .orderBy(asc(products.quantity), asc(products.id));

      return {
        totalLowStock: rows.length,
        items: rows.map((row) => ({
          ...row,
          shortfall: Math.max(0, row.reorderLevel - row.quantity),
        })),
      };
    },
  });

  // GET /reports/sales-summary — total sales & revenue plus daily breakdown
  typedApp.route({
    method: "GET",
    url: "/reports/sales-summary",
    schema: {
      description: "Get sales count, revenue, units sold, and daily breakdown",
      tags: ["Reports"],
      querystring: z.object({
        days: z.coerce.number().int().min(1).max(365).default(30),
      }),
      response: {
        200: z.object({
          days: z.number(),
          totalSalesCount: z.number(),
          totalRevenueCents: z.number(),
          totalUnitsSold: z.number(),
          daily: z.array(
            z.object({
              date: z.string(),
              salesCount: z.number(),
              revenueCents: z.number(),
            })
          ),
        }),
        401: errorSchema,
      },
    },
    handler: async (request) => {
      const { days } = request.query;
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

      const [totals] = await db
        .select({
          salesCount: count(),
          revenueCents: sql<string>`COALESCE(SUM(${sales.totalCents}), 0)`,
        })
        .from(sales)
        .where(gte(sales.createdAt, since));

      const [units] = await db
        .select({
          unitsSold: sql<string>`COALESCE(SUM(${saleItems.quantity}), 0)`,
        })
        .from(saleItems)
        .innerJoin(sales, eq(saleItems.saleId, sales.id))
        .where(gte(sales.createdAt, since));

      const dayExpr = sql<string>`TO_CHAR(${sales.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;

      const dailyRows = await db
        .select({
          date: dayExpr,
          salesCount: count(),
          revenueCents: sql<string>`COALESCE(SUM(${sales.totalCents}), 0)`,
        })
        .from(sales)
        .where(gte(sales.createdAt, since))
        .groupBy(dayExpr)
        .orderBy(desc(dayExpr));

      return {
        days,
        totalSalesCount: Number(totals?.salesCount ?? 0),
        totalRevenueCents: Number(totals?.revenueCents ?? 0),
        totalUnitsSold: Number(units?.unitsSold ?? 0),
        daily: dailyRows.map((row) => ({
          date: row.date,
          salesCount: Number(row.salesCount),
          revenueCents: Number(row.revenueCents),
        })),
      };
    },
  });

  // GET /reports/top-products — best-selling products ranked by units sold
  typedApp.route({
    method: "GET",
    url: "/reports/top-products",
    schema: {
      description: "Get top-selling products ranked by total units sold",
      tags: ["Reports"],
      querystring: z.object({
        limit: z.coerce.number().int().min(1).max(50).default(5),
        days: z.coerce.number().int().min(1).max(365).default(30),
      }),
      response: {
        200: z.object({
          days: z.number(),
          products: z.array(
            z.object({
              productId: z.number(),
              sku: z.string(),
              name: z.string(),
              unitsSold: z.number(),
              revenueCents: z.number(),
            })
          ),
        }),
        401: errorSchema,
      },
    },
    handler: async (request) => {
      const { limit, days } = request.query;
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

      const unitsExpr = sql<string>`COALESCE(SUM(${saleItems.quantity}), 0)`;

      const rows = await db
        .select({
          productId: products.id,
          sku: products.sku,
          name: products.name,
          unitsSold: unitsExpr,
          revenueCents: sql<string>`COALESCE(SUM(${saleItems.lineTotalCents}), 0)`,
        })
        .from(saleItems)
        .innerJoin(sales, eq(saleItems.saleId, sales.id))
        .innerJoin(products, eq(saleItems.productId, products.id))
        .where(gte(sales.createdAt, since))
        .groupBy(products.id, products.sku, products.name)
        .orderBy(desc(unitsExpr), asc(products.id))
        .limit(limit);

      return {
        days,
        products: rows.map((row) => ({
          productId: row.productId,
          sku: row.sku,
          name: row.name,
          unitsSold: Number(row.unitsSold),
          revenueCents: Number(row.revenueCents),
        })),
      };
    },
  });
}