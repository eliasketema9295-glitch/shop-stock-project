import { asc, count, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod/v4";
import { db } from "../db/index.js";
import { categories } from "../db/schema.js";

const errorSchema = z.object({
  error: z.string(),
  message: z.string(),
});

const categorySchema = z.object({
  id: z.number(),
  name: z.string(),
  createdAt: z.string(),
});

export async function categoryRoutes(app: FastifyInstance) {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // GET /categories — list all categories with pagination
  typedApp.route({
    method: "GET",
    url: "/categories",
    schema: {
      description: "List product categories with pagination",
      tags: ["Categories"],
      querystring: z.object({
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20),
      }),
      response: {
        200: z.object({
          data: z.array(categorySchema),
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

      const [{ total }] = await db.select({ total: count() }).from(categories);
      const rows = await db
        .select()
        .from(categories)
        .orderBy(asc(categories.id))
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

  // POST /categories — create a new category
  typedApp.route({
    method: "POST",
    url: "/categories",
    schema: {
      description: "Create a new product category",
      tags: ["Categories"],
      body: z.object({
        name: z.string().trim().min(2, "Category name must be at least 2 characters"),
      }),
      response: {
        201: categorySchema,
        400: errorSchema,
        401: errorSchema,
        409: errorSchema,
      },
    },
    handler: async (request, reply) => {
      const { name } = request.body;

      const [existing] = await db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.name, name))
        .limit(1);

      if (existing) {
        return reply.code(409).send({
          error: "Conflict",
          message: `Category "${name}" already exists`,
        });
      }

      const [created] = await db
        .insert(categories)
        .values({ name })
        .returning();

      return reply.code(201).send({
        ...created,
        createdAt: created.createdAt.toISOString(),
      });
    },
  });
}