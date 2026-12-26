import { and, count, desc, eq, gte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod/v4";
import { db } from "../db/index.js";
import { products, saleItems, sales, stockMovements } from "../db/schema.js";

class ApiHttpError extends Error {
  constructor(
    public statusCode: number,
    public errorType: string,
    message: string
  ) {
    super(message);
  }
}

const errorSchema = z.object({
  error: z.string(),
  message: z.string(),
});

const saleItemSchema = z.object({
  id: z.number(),
  productId: z.number(),
  productSku: z.string(),
  productName: z.string(),
  quantity: z.number(),
  unitPriceCents: z.number(),
  lineTotalCents: z.number(),
});

const saleSummarySchema = z.object({
  id: z.number(),
  totalCents: z.number(),
  notes: z.string().nullable(),
  createdAt: z.string(),
});

const saleDetailSchema = saleSummarySchema.extend({
  items: z.array(saleItemSchema),
});

export async function saleRoutes(app: FastifyInstance) {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // GET /sales — list sales receipts with pagination
  typedApp.route({
    method: "GET",
    url: "/sales",
    schema: {
      description: "List sales receipts newest first with pagination",
      tags: ["Sales"],
      querystring: z.object({
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20),
      }),
      response: {
        200: z.object({
          data: z.array(saleSummarySchema),
          pagination: z.object({
            page: z.number(),
            limit: z.number(),
            total: z.number(),
            totalPages: z.number(),
          }),
        }),
        401: errorSchema,
      },
    },
    handler: async (request) => {
      const { page, limit } = request.query;
      const offset = (page - 1) * limit;

      const [{ total }] = await db.select({ total: count() }).from(sales);
      const rows = await db
        .select()
        .from(sales)
        .orderBy(desc(sales.createdAt), desc(sales.id))
        .limit(limit)
        .offset(offset);

      return {
        data: rows.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      };
    },
  });

  // GET /sales/:id — view one full sale receipt with its line items
  typedApp.route({
    method: "GET",
    url: "/sales/:id",
    schema: {
      description: "Get one sale receipt and its purchased items by ID",
      tags: ["Sales"],
      params: z.object({
        id: z.coerce.number().int().positive(),
      }),
      response: {
        200: saleDetailSchema,
        401: errorSchema,
        404: errorSchema,
      },
    },
    handler: async (request, reply) => {
      const { id } = request.params;

      const [sale] = await db
        .select()
        .from(sales)
        .where(eq(sales.id, id))
        .limit(1);

      if (!sale) {
        return reply.code(404).send({
          error: "NotFound",
          message: `Sale #${id} not found`,
        });
      }

      const items = await db
        .select({
          id: saleItems.id,
          productId: saleItems.productId,
          productSku: products.sku,
          productName: products.name,
          quantity: saleItems.quantity,
          unitPriceCents: saleItems.unitPriceCents,
          lineTotalCents: saleItems.lineTotalCents,
        })
        .from(saleItems)
        .innerJoin(products, eq(saleItems.productId, products.id))
        .where(eq(saleItems.saleId, id));

      return {
        id: sale.id,
        totalCents: sale.totalCents,
        notes: sale.notes,
        createdAt: sale.createdAt.toISOString(),
        items,
      };
    },
  });

  // POST /sales — record a new sale atomically (never allows negative stock!)
  typedApp.route({
    method: "POST",
    url: "/sales",
    schema: {
      description:
        "Record a sale. Looks up official prices, blocks negative stock, updates product quantities, and logs stock movements in one transaction.",
      tags: ["Sales"],
      body: z.object({
        notes: z.string().trim().max(500).optional(),
        items: z
          .array(
            z.object({
              productId: z.number().int().positive(),
              quantity: z.number().int().positive(),
            })
          )
          .min(1, "A sale must include at least 1 item"),
      }),
      response: {
        201: saleDetailSchema,
        400: errorSchema,
        401: errorSchema,
        404: errorSchema,
        409: errorSchema,
      },
    },
    handler: async (request, reply) => {
      const { notes, items } = request.body;

      // Combine quantities if the same productId appears twice in the request
      const mergedMap = new Map<number, number>();
      for (const item of items) {
        mergedMap.set(item.productId, (mergedMap.get(item.productId) ?? 0) + item.quantity);
      }

      // Sort by productId to avoid database lock deadlocks
      const normalizedItems = Array.from(mergedMap.entries())
        .map(([productId, quantity]) => ({ productId, quantity }))
        .sort((a, b) => a.productId - b.productId);

      try {
        const createdSaleDetail = await db.transaction(async (tx) => {
          let totalCents = 0;
          const preparedLines: Array<{
            productId: number;
            productSku: string;
            productName: string;
            quantity: number;
            unitPriceCents: number;
            lineTotalCents: number;
            quantityAfter: number;
          }> = [];

          for (const line of normalizedItems) {
            const [product] = await tx
              .select({
                id: products.id,
                sku: products.sku,
                name: products.name,
                priceCents: products.priceCents,
                quantity: products.quantity,
                isActive: products.isActive,
              })
              .from(products)
              .where(eq(products.id, line.productId))
              .limit(1);

            if (!product) {
              throw new ApiHttpError(
                404,
                "NotFound",
                `Product #${line.productId} not found`
              );
            }

            if (!product.isActive) {
              throw new ApiHttpError(
                400,
                "BadRequest",
                `Product "${product.name}" is inactive and cannot be sold`
              );
            }

            // Atomic conditional update: ONLY subtracts if quantity >= requested
            const [updated] = await tx
              .update(products)
              .set({
                quantity: sql`${products.quantity} - ${line.quantity}`,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(products.id, line.productId),
                  gte(products.quantity, line.quantity)
                )
              )
              .returning({ quantity: products.quantity });

            if (!updated) {
              throw new ApiHttpError(
                409,
                "Conflict",
                `Insufficient stock for "${product.name}" (SKU ${product.sku}): requested ${line.quantity}, available ${product.quantity}`
              );
            }

            const lineTotalCents = product.priceCents * line.quantity;
            totalCents += lineTotalCents;

            preparedLines.push({
              productId: product.id,
              productSku: product.sku,
              productName: product.name,
              quantity: line.quantity,
              unitPriceCents: product.priceCents,
              lineTotalCents,
              quantityAfter: updated.quantity,
            });
          }

          const [createdSale] = await tx
            .insert(sales)
            .values({
              totalCents,
              notes: notes ?? null,
            })
            .returning();

          const insertedItems = await tx
            .insert(saleItems)
            .values(
              preparedLines.map((line) => ({
                saleId: createdSale.id,
                productId: line.productId,
                quantity: line.quantity,
                unitPriceCents: line.unitPriceCents,
                lineTotalCents: line.lineTotalCents,
              }))
            )
            .returning();

          await tx.insert(stockMovements).values(
            preparedLines.map((line) => ({
              productId: line.productId,
              saleId: createdSale.id,
              movementType: "out" as const,
              quantityChange: -line.quantity,
              quantityAfter: line.quantityAfter,
              reason: `Sale #${createdSale.id}`,
            }))
          );

          return {
            id: createdSale.id,
            totalCents: createdSale.totalCents,
            notes: createdSale.notes,
            createdAt: createdSale.createdAt.toISOString(),
            items: insertedItems.map((row, idx) => ({
              id: row.id,
              productId: row.productId,
              productSku: preparedLines[idx].productSku,
              productName: preparedLines[idx].productName,
              quantity: row.quantity,
              unitPriceCents: row.unitPriceCents,
              lineTotalCents: row.lineTotalCents,
            })),
          };
        });

        return reply.code(201).send(createdSaleDetail);
      } catch (err) {
        if (err instanceof ApiHttpError) {
          return reply.code(err.statusCode as 400 | 404 | 409).send({
            error: err.errorType,
            message: err.message,
          });
        }
        throw err;
      }
    },
  });
}