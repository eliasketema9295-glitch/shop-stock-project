import Fastify from "fastify";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { z } from "zod/v4";
import { requireApiKey } from "./middleware/auth.js";
import { categoryRoutes } from "./routes/categories.js";
import { productRoutes } from "./routes/products.js";
import { reportRoutes } from "./routes/reports.js";
import { saleRoutes } from "./routes/sales.js";
import { stockRoutes } from "./routes/stock.js";
import { supplierRoutes } from "./routes/suppliers.js";

export async function buildApp(options?: { logger?: boolean }) {
  const app = Fastify({
    logger: options?.logger ?? true,
  });

  // Connect Zod validation to Fastify
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Register OpenAPI / Swagger docs
  await app.register(swagger, {
    openapi: {
      info: {
        title: "Shop Stock & Sales API",
        description: "REST API for managing shop products, stock movements, and sales",
        version: "1.0.0",
      },
      components: {
        securitySchemes: {
          apiKey: {
            type: "apiKey",
            name: "x-api-key",
            in: "header",
          },
        },
      },
      security: [{ apiKey: [] }],
    },
    transform: jsonSchemaTransform,
  });

  await app.register(swaggerUi, {
    routePrefix: "/docs",
  });

  // Public route: GET /health
  app.withTypeProvider<ZodTypeProvider>().route({
    method: "GET",
    url: "/health",
    schema: {
      description: "Check if the Shop Stock & Sales API is running",
      tags: ["System"],
      security: [],
      response: {
        200: z.object({
          status: z.string(),
          service: z.string(),
        }),
      },
    },
    handler: async () => {
      return {
        status: "ok",
        service: "shop-stock-sales-api",
      };
    },
  });

  // Protected routes: require valid x-api-key
  await app.register(async (protectedApp) => {
    protectedApp.addHook("onRequest", requireApiKey);
    await protectedApp.register(categoryRoutes);
    await protectedApp.register(supplierRoutes);
    await protectedApp.register(productRoutes);
    await protectedApp.register(stockRoutes);
    await protectedApp.register(saleRoutes);
    await protectedApp.register(reportRoutes);
  });

  return app;
}