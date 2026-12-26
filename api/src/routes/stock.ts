import { and, count, desc, eq, gte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod/v4";
import { db } from "../db/index.js";
import { products, stockMovements } from "../db/schema.js";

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

const movementSchema = z.object({
  id: z.number(),
  productId: z.number(),
  productSku: z.string(),
  productName: z.string(),
  saleId: z.number().nullable(),
  movementType: z.enum(["in", "out", "adjustment"]),
  quantityChange: z.number(),
  quantityAfter: z.number(),
  reason: z.string().nullable(),
  createdAt: z.string(),
});

export async function stockRoutes(app: FastifyInstance) {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // GET /stock/movements — view stock movement history with filters & pagination
  typedApp.route({
    method: "GET",
    url: "/stock/movements",
    schema: {
      description: "List stock movements (in, out, adjustment) newest first",
      tags: ["Stock"],
      querystring: z.object({
        productId: z.coerce.number().int().positive().optional(),
        movementType: z.enum(["in", "out", "adjustment"]).optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20),
      }),
      response: {
        200: z.object({
          data: z.array(movementSchema),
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
      const { productId, movementType, page, limit } = request.query;
      const filters = [];

      if (productId !== undefined) {
        filters.push(eq(stockMovements.productId, productId));
      }
      if (movementType !== undefined) {
        filters.push(eq(stockMovements.movementType, movementType));
      }

      const whereClause = filters.length > 0 ? and(...filters) : undefined;
      const offset = (page - 1) * limit;

      const [{ total }] = await db
        .select({ total: count() })
        .from(stockMovements)
        .where(whereClause);

      const rows = await db
        .select({
          id: stockMovements.id,
          productId: stockMovements.productId,
          productSku: products.sku,
          productName: products.name,
          saleId: stockMovements.saleId,
          movementType: stockMovements.movementType,
          quantityChange: stockMovements.quantityChange,
          quantityAfter: stockMovements.quantityAfter,
          reason: stockMovements.reason,
          createdAt: stockMovements.createdAt,
        })
        .from(stockMovements)
        .innerJoin(products, eq(stockMovements.productId, products.id))
        .where(whereClause)
        .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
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

  // POST /stock/movements — restock ("in") or adjust stock ("adjustment")
  typedApp.route({
    method: "POST",
    url: "/stock/movements",
    schema: {
      description:
        "Restock a product (movementType='in', positive quantityChange) or adjust stock (movementType='adjustment', positive or negative quantityChange)",
      tags: ["Stock"],
      body: z.object({
        productId: z.number().int().positive(),
        movementType: z.enum(["in", "adjustment"]),
        quantityChange: z
          .number()
          .int()
          .refine((val) => val !== 0, "quantityChange cannot be 0"),
        reason: z.string().trim().min(2).max(300),
      }),
      response: {
        201: movementSchema,
        400: errorSchema,
        401: errorSchema,
        404: errorSchema,
        409: errorSchema,
      },
    },
    handler: async (request, reply) => {
      const { productId, movementType, quantityChange, reason } = request.body;

      if (movementType === "in" && quantityChange < 0) {
        return reply.code(400).send({
          error: "BadRequest",
          message: "Restock (movementType='in') must have a positive quantityChange",
        });
      }

      try {
        const result = await db.transaction(async (tx) => {
          const [existing] = await tx
            .select({
              id: products.id,
              sku: products.sku,
              name: products.name,
              quantity: products.quantity,
            })
            .from(products)
            .where(eq(products.id, productId))
            .limit(1);

          if (!existing) {
            throw new ApiHttpError(404, "NotFound", `Product #${productId} not found`);
          }

          let updatedProduct;
          if (quantityChange < 0) {
            const needed = Math.abs(quantityChange);
            const [updated] = await tx
              .update(products)
              .set({
                quantity: sql`${products.quantity} - ${needed}`,
                updatedAt: new Date(),
              })
              .where(and(eq(products.id, productId), gte(products.quantity, needed)))
              .returning();

            if (!updated) {
              throw new ApiHttpError(
                409,
                "Conflict",
                `Insufficient stock for "${existing.name}": available ${existing.quantity}, cannot subtract ${needed}`
              );
            }
            updatedProduct = updated;
          } else {
            const [updated] = await tx
              .update(products)
              .set({
                quantity: sql`${products.quantity} + ${quantityChange}`,
                updatedAt: new Date(),
              })
              .where(eq(products.id, productId))
              .returning();

            updatedProduct = updated;
          }

          const [movement] = await tx
            .insert(stockMovements)
            .values({
              productId,
              movementType,
              quantityChange,
              quantityAfter: updatedProduct.quantity,
              reason,
            })
            .returning();

          return {
            id: movement.id,
            productId: movement.productId,
            productSku: existing.sku,
            productName: existing.name,
            saleId: movement.saleId,
            movementType: movement.movementType,
            quantityChange: movement.quantityChange,
            quantityAfter: movement.quantityAfter,
            reason: movement.reason,
            createdAt: movement.createdAt.toISOString(),
          };
        });

        return reply.code(201).send(result);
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