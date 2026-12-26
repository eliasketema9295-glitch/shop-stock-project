import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createShopServer } from "./tools/shopTools.js";

const server = createShopServer();

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("shop-stock-project (v3) MCP server running on stdio");
}

main().catch((error) => {
  console.error("Failed to start MCP server:", error);
  process.exit(1);
});