import { buildApp } from "./app.js";
import { env } from "./config/env.js";

const app = await buildApp({ logger: true });

try {
  await app.listen({ port: env.PORT, host: env.HOST });
  console.log(`Swagger Docs ready at http://${env.HOST}:${env.PORT}/docs`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}