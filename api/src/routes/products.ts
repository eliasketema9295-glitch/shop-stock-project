import { and, asc, count, eq, ilike, lte, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod/v4";
import { db } from "../db/index.js";
import { categories, products, stockMovements, suppliers } from "../db/schema.js";

const errorSchema = z.object({
  error: z.string(),
  message: z.string(),
});

const productResponseSchema = z.object({
  id: z.number(),
  sku: z.string(),
  name: z.string(),
  categoryId: z.number(),
  categoryName: z.string(),
  supplierId: z.number(),
  supplierName: z.string(),
  priceCents: z.number(),
  quantity: z.number(),
  reorderLevel: z.number(),
  isLowStock: z.boolean(),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

async function getProductWithNames(productId: number) {
  const [row] = await db
    .select({
      id: products.id,
      sku: products.sku,
      name: products.name,
      categoryId: products.categoryId,
      categoryName: categories.name,
      supplierId: products.supplierId,
      supplierName: suppliers.name,
      priceCents: products.priceCents,
      quantity: products.quantity,
      reorderLevel: products.reorderLevel,
      isActive: products.isActive,
      createdAt: products.createdAt,
      updatedAt: products.updatedAt,
    })
    .from(products)
    .innerJoin(categories, eq(products.categoryId, categories.id))
    .innerJoin(suppliers, eq(products.supplierId, suppliers.id))
    .where(eq(products.id, productId))
    .limit(1);

  if (!row) return null;

  return {
    ...row,
    isLowStock: row.quantity <= row.reorderLevel,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function productRoutes(app: FastifyInstance) {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // GET /products — list products with search, filters, and pagination
  typedApp.route({
    method: "GET",
    url: "/products",
    schema: {
      description: "List shop products with pagination, search, and filters",
      tags: ["Products"],
      querystring: z.object({
        search: z.string().trim().optional(),
        categoryId: z.coerce.number().int().positive().optional(),
        lowStock: z.enum(["true", "false"]).optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20),
      }),
      response: {
        200: z.object({
          data: z.array(productResponseSchema),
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
      const { search, categoryId, lowStock, page, limit } = request.query;

      const filters = [];

      if (search) {
        filters.push(
          or(
            ilike(products.name, `%${search}%`),
            ilike(products.sku, `%${search}%`)
          )
        );
      }

      if (categoryId !== undefined) {
        filters.push(eq(products.categoryId, categoryId));
      }

      if (lowStock === "true") {
        filters.push(lte(products.quantity, products.reorderLevel));
      }

      const whereClause = filters.length > 0 ? and(...filters) : undefined;
      const offset = (page - 1) * limit;

      const [{ total }] = await db
        .select({ total: count() })
        .from(products)
        .where(whereClause);

      const rows = await db
        .select({
          id: products.id,
          sku: products.sku,
          name: products.name,
          categoryId: products.categoryId,
          categoryName: categories.name,
          supplierId: products.supplierId,
          supplierName: suppliers.name,
          priceCents: products.priceCents,
          quantity: products.quantity,
          reorderLevel: products.reorderLevel,
          isActive: products.isActive,
          createdAt: products.createdAt,
          updatedAt: products.updatedAt,
        })
        .from(products)
        .innerJoin(categories, eq(products.categoryId, categories.id))
        .innerJoin(suppliers, eq(products.supplierId, suppliers.id))
        .where(whereClause)
        .orderBy(asc(products.id))
        .limit(limit)
        .offset(offset);

      return {
        data: rows.map((row) => ({
          ...row,
          isLowStock: row.quantity <= row.reorderLevel,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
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

  // GET /products/:id — get one single product by ID
  typedApp.route({
    method: "GET",
    url: "/products/:id",
    schema: {
      description: "Get one product by its ID",
      tags: ["Products"],
      params: z.object({
        id: z.coerce.number().int().positive(),
      }),
      response: {
        200: productResponseSchema,
        401: errorSchema,
        404: errorSchema,
      },
    },
    handler: async (request, reply) => {
      const { id } = request.params;
      const product = await getProductWithNames(id);

      if (!product) {
        return reply.code(404).send({
          error: "NotFound",
          message: `Product #${id} not found`,
        });
      }

      return product;
    },
  });

  // POST /products — add a new product (and log initial stock if quantity > 0)
  typedApp.route({
    method: "POST",
    url: "/products",
    schema: {
      description: "Create a new product in the shop",
      tags: ["Products"],
      body: z.object({
        sku: z.string().trim().min(2),
        name: z.string().trim().min(2),
        categoryId: z.number().int().positive(),
        supplierId: z.number().int().positive(),
        priceCents: z.number().int().min(0),
        quantity: z.number().int().min(0).default(0),
        reorderLevel: z.number().int().min(0).default(5),
      }),
      response: {
        201: productResponseSchema,
        400: errorSchema,
        401: errorSchema,
        409: errorSchema,
      },
    },
    handler: async (request, reply) => {
      const body = request.body;

      const [existingSku] = await db
        .select({ id: products.id })
        .from(products)
        .where(eq(products.sku, body.sku))
        .limit(1);

      if (existingSku) {
        return reply.code(409).send({
          error: "Conflict",
          message: `Product with SKU "${body.sku}" already exists`,
        });
      }

      const [cat] = await db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.id, body.categoryId))
        .limit(1);

      if (!cat) {
        return reply.code(400).send({
          error: "BadRequest",
          message: `Category #${body.categoryId} does not exist`,
        });
      }

      const [sup] = await db
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(eq(suppliers.id, body.supplierId))
        .limit(1);

      if (!sup) {
        return reply.code(400).send({
          error: "BadRequest",
          message: `Supplier #${body.supplierId} does not exist`,
        });
      }

      const createdId = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(products)
          .values({
            sku: body.sku,
            name: body.name,
            categoryId: body.categoryId,
            supplierId: body.supplierId,
            priceCents: body.priceCents,
            quantity: body.quantity,
            reorderLevel: body.reorderLevel,
          })
          .returning({ id: products.id });

        if (body.quantity > 0) {
          await tx.insert(stockMovements).values({
            productId: inserted.id,
            movementType: "in",
            quantityChange: body.quantity,
            quantityAfter: body.quantity,
            reason: "Initial stock on product creation",
          });
        }

        return inserted.id;
      });

      const fullProduct = await getProductWithNames(createdId);
      return reply.code(201).send(fullProduct!);
    },
  });

  // PATCH /products/:id — update product details (quantity must go through stock or sales!)
  typedApp.route({
    method: "PATCH",
    url: "/products/:id",
    schema: {
      description: "Update product details (price, name, reorder level, active status)",
      tags: ["Products"],
      params: z.object({
        id: z.coerce.number().int().positive(),
      }),
      body: z
        .object({
          name: z.string().trim().min(2).optional(),
          categoryId: z.number().int().positive().optional(),
          supplierId: z.number().int().positive().optional(),
          priceCents: z.number().int().min(0).optional(),
          reorderLevel: z.number().int().min(0).optional(),
          isActive: z.boolean().optional(),
        })
        .refine((obj) => Object.keys(obj).length > 0, {
          message: "Provide at least one field to update",
        }),
      response: {
        200: productResponseSchema,
        400: errorSchema,
        401: errorSchema,
        404: errorSchema,
      },
    },
    handler: async (request, reply) => {
      const { id } = request.params;
      const updates = request.body;

      if (updates.categoryId !== undefined) {
        const [cat] = await db
          .select({ id: categories.id })
          .from(categories)
          .where(eq(categories.id, updates.categoryId))
          .limit(1);
        if (!cat) {
          return reply.code(400).send({
            error: "BadRequest",
            message: `Category #${updates.categoryId} does not exist`,
          });
        }
      }

      if (updates.supplierId !== undefined) {
        const [sup] = await db
          .select({ id: suppliers.id })
          .from(suppliers)
         .where(eq(suppliers.id, updates.supplierId))
          .limit(1);
        if (!sup) {
          return reply.code(400).send({
            error: "BadRequest",
            message: `Supplier #${updates.supplierId} does not exist`,
          });
        }
      }

      const [updated] = await db
        .update(products)
        .set({
          ...updates,
          updatedAt: new Date(),
        })
        .where(eq(products.id, id))
        .returning({ id: products.id });

      if (!updated) {
        return reply.code(404).send({
          error: "NotFound",
          message: `Product #${id} not found`,
        });
      }

      const fullProduct = await getProductWithNames(updated.id);
      return fullProduct!;
    },
  });
}