import { asc, count, eq, ilike } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod/v4";
import { db } from "../db/index.js";
import { suppliers } from "../db/schema.js";

const errorSchema = z.object({
  error: z.string(),
  message: z.string(),
});

const supplierSchema = z.object({
  id: z.number(),
  name: z.string(),
  phone: z.string(),
  email: z.string(),
  createdAt: z.string(),
});

export async function supplierRoutes(app: FastifyInstance) {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // GET /suppliers — list suppliers with search and pagination
  typedApp.route({
    method: "GET",
    url: "/suppliers",
    schema: {
      description: "List suppliers with search and pagination",
      tags: ["Suppliers"],
      querystring: z.object({
        search: z.string().trim().optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(20),
      }),
      response: {
        200: z.object({
          data: z.array(supplierSchema),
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
      const { search, page, limit } = request.query;
      const whereClause = search ? ilike(suppliers.name, `%${search}%`) : undefined;
      const offset = (page - 1) * limit;

      const [{ total }] = await db
        .select({ total: count() })
        .from(suppliers)
        .where(whereClause);

      const rows = await db
        .select()
        .from(suppliers)
        .where(whereClause)
        .orderBy(asc(suppliers.id))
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

  // POST /suppliers — add a new supplier
  typedApp.route({
    method: "POST",
    url: "/suppliers",
    schema: {
      description: "Add a new supplier",
      tags: ["Suppliers"],
      body: z.object({
        name: z.string().trim().min(2),
        phone: z.string().trim().min(5),
        email: z.email(),
      }),
      response: {
        201: supplierSchema,
        401: errorSchema,
        409: errorSchema,
      },
    },
    handler: async (request, reply) => {
      const { name, phone, email } = request.body;

      const [existing] = await db
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(eq(suppliers.email, email))
        .limit(1);

      if (existing) {
        return reply.code(409).send({
          error: "Conflict",
          message: `A supplier with email "${email}" already exists`,
        });
      }

      const [created] = await db
        .insert(suppliers)
        .values({ name, phone, email })
        .returning();

      return reply.code(201).send({
        ...created,
        createdAt: created.createdAt.toISOString(),
      });
    },
  });

  // PATCH /suppliers/:id — update supplier details
  typedApp.route({
    method: "PATCH",
    url: "/suppliers/:id",
    schema: {
      description: "Update a supplier by ID",
      tags: ["Suppliers"],
      params: z.object({
        id: z.coerce.number().int().positive(),
      }),
      body: z
        .object({
          name: z.string().trim().min(2).optional(),
          phone: z.string().trim().min(5).optional(),
          email: z.email().optional(),
        })
        .refine((obj) => Object.keys(obj).length > 0, {
          message: "Provide at least one field to update",
        }),
      response: {
        200: supplierSchema,
        401: errorSchema,
        404: errorSchema,
        409: errorSchema,
      },
    },
    handler: async (request, reply) => {
      const { id } = request.params;
      const updates = request.body;

      if (updates.email) {
        const [conflict] = await db
          .select({ id: suppliers.id })
          .from(suppliers)
          .where(eq(suppliers.email, updates.email))
          .limit(1);
        if (conflict && conflict.id !== id) {
          return reply.code(409).send({
            error: "Conflict",
            message: `Email "${updates.email}" is already used by another supplier`,
          });
        }
      }

      const [updated] = await db
        .update(suppliers)
        .set(updates)
        .where(eq(suppliers.id, id))
        .returning();

      if (!updated) {
        return reply.code(404).send({
          error: "NotFound",
          message: `Supplier #${id} not found`,
        });
      }

      return {
        ...updated,
        createdAt: updated.createdAt.toISOString(),
      };
    },
  });
}