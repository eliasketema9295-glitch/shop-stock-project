import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createShopServer, type ApiRequestFn } from "../src/tools/shopTools.js";

async function connectTestClient(mockApi: ApiRequestFn) {
  const server = createShopServer(mockApi);
  const client = new Client({ name: "mcp-test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    client,
    cleanup: async () => {
      await client.close();
      await server.close();
    },
  };
}

function getText(result: unknown): string {
  const r = result as { content?: Array<{ type: string; text?: string }> };
  return r.content?.[0]?.text ?? "";
}

describe("Shop Stock & Sales MCP Server", () => {
  let cleanupFn: (() => Promise<void>) | undefined;

  afterEach(async () => {
    if (cleanupFn) {
      await cleanupFn();
      cleanupFn = undefined;
    }
  });

  it("1. Registers all 7 tools, 1 resource, and 1 prompt", async () => {
    const mockApi: ApiRequestFn = async () => ({}) as never;
    const { client, cleanup } = await connectTestClient(mockApi);
    cleanupFn = cleanup;

    const tools = await client.listTools();
    const toolNames = tools.tools.map((t) => t.name);
    for (const expected of [
      "ping",
      "check_stock",
      "low_stock_report",
      "sales_summary",
      "top_selling_products",
      "restock_product",
      "record_sale",
    ]) {
      assert.ok(toolNames.includes(expected), `Missing tool: ${expected}`);
    }

    const resources = await client.listResources();
    assert.ok(
      resources.resources.some((r) => r.uri === "shop://inventory/low-stock")
    );

    const prompts = await client.listPrompts();
    assert.ok(prompts.prompts.some((p) => p.name === "end_of_day_report"));
  });

  it("2. ping echoes back message", async () => {
    const mockApi: ApiRequestFn = async () => ({}) as never;
    const { client, cleanup } = await connectTestClient(mockApi);
    cleanupFn = cleanup;

    const res = await client.callTool({
      name: "ping",
      arguments: { message: "hello-test" },
    });
    assert.match(getText(res), /pong from shop-stock-project \(v3\): hello-test/);
  });

  it("3. check_stock calls /products and formats output", async () => {
    const calls: string[] = [];
    const mockApi: ApiRequestFn = async (endpoint) => {
      calls.push(endpoint);
      return {
        data: [
          {
            id: 1,
            sku: "SKU-1001",
            name: "Coffee Beans",
            categoryName: "Beverages",
            supplierName: "Demo Supplier",
            priceCents: 45000,
            quantity: 20,
            reorderLevel: 5,
            isLowStock: false,
            isActive: true,
          },
        ],
        pagination: { total: 1 },
      } as never;
    };

    const { client, cleanup } = await connectTestClient(mockApi);
    cleanupFn = cleanup;

    const res = await client.callTool({
      name: "check_stock",
      arguments: { search: "Coffee" },
    });
    assert.equal(calls[0], "/products?limit=20&search=Coffee");
    assert.match(getText(res), /Coffee Beans/);
    assert.match(getText(res), /450\.00 ETB/);
  });

  it("4. low_stock_report calls /reports/low-stock", async () => {
    const calls: string[] = [];
    const mockApi: ApiRequestFn = async (endpoint) => {
      calls.push(endpoint);
      return {
        totalLowStock: 1,
        items: [
          {
            id: 3,
            sku: "SKU-1003",
            name: "Green Tea",
            categoryName: "Beverages",
            supplierName: "Tea Co",
            supplierPhone: "+251900000001",
            quantity: 2,
            reorderLevel: 6,
            shortfall: 4,
          },
        ],
      } as never;
    };

    const { client, cleanup } = await connectTestClient(mockApi);
    cleanupFn = cleanup;

    const res = await client.callTool({ name: "low_stock_report", arguments: {} });
    assert.equal(calls[0], "/reports/low-stock");
    assert.match(getText(res), /Green Tea/);
    assert.match(getText(res), /\+251900000001/);
  });

  it("5. sales_summary and top_selling_products call report endpoints", async () => {
    const calls: string[] = [];
    const mockApi: ApiRequestFn = async (endpoint) => {
      calls.push(endpoint);
      if (endpoint.startsWith("/reports/sales-summary")) {
        return {
          days: 7,
          totalSalesCount: 2,
          totalRevenueCents: 15000,
          totalUnitsSold: 4,
          daily: [{ date: "2026-12-01", salesCount: 2, revenueCents: 15000 }],
        } as never;
      }
      return {
        days: 7,
        products: [
          {
            productId: 1,
            sku: "SKU-1001",
            name: "Coffee Beans",
            unitsSold: 4,
            revenueCents: 15000,
          },
        ],
      } as never;
    };

    const { client, cleanup } = await connectTestClient(mockApi);
    cleanupFn = cleanup;

    const sumRes = await client.callTool({ name: "sales_summary", arguments: { days: 7 } });
    assert.equal(calls[0], "/reports/sales-summary?days=7");
    assert.match(getText(sumRes), /150\.00 ETB/);

    const topRes = await client.callTool({
      name: "top_selling_products",
      arguments: { limit: 3, days: 7 },
    });
    assert.equal(calls[1], "/reports/top-products?limit=3&days=7");
    assert.match(getText(topRes), /Coffee Beans/);
  });

  it("6. restock_product previews without saving, then saves when confirm=true", async () => {
    const calls: Array<{ endpoint: string; method?: string }> = [];
    const mockApi: ApiRequestFn = async (endpoint, init) => {
      calls.push({ endpoint, method: init?.method });
      if (endpoint === "/products/3") {
        return { id: 3, sku: "SKU-1003", name: "Green Tea", quantity: 2 } as never;
      }
      return {
        id: 20,
        productId: 3,
        productSku: "SKU-1003",
        productName: "Green Tea",
        quantityChange: 10,
        quantityAfter: 12,
        reason: "Restock delivery",
      } as never;
    };

    const { client, cleanup } = await connectTestClient(mockApi);
    cleanupFn = cleanup;

    const preview = await client.callTool({
      name: "restock_product",
      arguments: { productId: 3, quantity: 10 },
    });
    assert.equal(calls[0].endpoint, "/products/3");
    assert.match(getText(preview), /PREVIEW/);
    assert.match(getText(preview), /Projected Stock After: 12/);

    const saved = await client.callTool({
      name: "restock_product",
      arguments: { productId: 3, quantity: 10, confirm: true },
    });
    assert.equal(calls[1].endpoint, "/stock/movements");
    assert.equal(calls[1].method, "POST");
    assert.match(getText(saved), /Restock Saved!/);
    assert.match(getText(saved), /New Stock Level: 12/);
  });

  it("7. record_sale previews safely and saves only when confirm=true", async () => {
    const calls: Array<{ endpoint: string; method?: string }> = [];
    const mockApi: ApiRequestFn = async (endpoint, init) => {
      calls.push({ endpoint, method: init?.method });
      if (endpoint === "/products/1") {
        return {
          id: 1,
          sku: "SKU-1001",
          name: "Coffee Beans",
          priceCents: 45000,
          quantity: 20,
          isActive: true,
        } as never;
      }
      return {
        id: 99,
        totalCents: 90000,
        notes: null,
        items: [
          {
            productId: 1,
            productSku: "SKU-1001",
            productName: "Coffee Beans",
            quantity: 2,
            unitPriceCents: 45000,
            lineTotalCents: 90000,
          },
        ],
      } as never;
    };

    const { client, cleanup } = await connectTestClient(mockApi);
    cleanupFn = cleanup;

    const preview = await client.callTool({
      name: "record_sale",
      arguments: { items: [{ productId: 1, quantity: 2 }] },
    });
    assert.equal(calls[0].endpoint, "/products/1");
    assert.match(getText(preview), /SALE PREVIEW/);
    assert.match(getText(preview), /900\.00 ETB/);

    const saved = await client.callTool({
      name: "record_sale",
      arguments: { items: [{ productId: 1, quantity: 2 }], confirm: true },
    });
    assert.equal(calls[1].endpoint, "/sales");
    assert.equal(calls[1].method, "POST");
    assert.match(getText(saved), /Receipt #99/);
  });

  it("8. Handles API errors gracefully without crashing", async () => {
    const mockApi: ApiRequestFn = async () => {
      throw new Error("Cannot reach the Shop API");
    };

    const { client, cleanup } = await connectTestClient(mockApi);
    cleanupFn = cleanup;

    const res = await client.callTool({ name: "low_stock_report", arguments: {} });
    assert.equal((res as { isError?: boolean }).isError, true);
    assert.match(getText(res), /Cannot reach the Shop API/);
  });
  
it("9. Reads resource and prompt cleanly", async () => {
    const mockApi: ApiRequestFn = async () => ({ totalLowStock: 0, items: [] }) as never;
    const { client, cleanup } = await connectTestClient(mockApi);
    cleanupFn = cleanup;

    const resource = await client.readResource({ uri: "shop://inventory/low-stock" });
    const firstContent = resource.contents[0] as { text?: string } | undefined;
    assert.match(firstContent?.text ?? "", /totalLowStock/);

    const prompt = await client.getPrompt({ name: "end_of_day_report" });
    const msgContent = prompt.messages[0]?.content as { text?: string } | undefined;
    assert.match(msgContent?.text ?? "", /sales_summary/);
  });
});