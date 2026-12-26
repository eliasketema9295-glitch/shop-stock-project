import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { apiRequest } from "../client.js";

export type ApiRequestFn = <T>(endpoint: string, init?: RequestInit) => Promise<T>;

interface ProductDto {
  id: number;
  sku: string;
  name: string;
  categoryName: string;
  supplierName: string;
  priceCents: number;
  quantity: number;
  reorderLevel: number;
  isLowStock: boolean;
  isActive: boolean;
}

function formatBirr(priceCents: number): string {
  return `${(priceCents / 100).toFixed(2)} ETB`;
}

function errorResponse(err: unknown) {
  const message = err instanceof Error ? err.message : "Unknown error occurred";
  return {
    isError: true,
    content: [{ type: "text" as const, text: `Error: ${message}` }],
  };
}

export function createShopServer(apiFn: ApiRequestFn = apiRequest): McpServer {
  const server = new McpServer({
    name: "shop-stock-project-v3",
    version: "1.0.0",
  });

  // Tool 0: ping
  server.registerTool(
    "ping",
    {
      description: "Check if the Shop Stock & Sales MCP server is alive",
      annotations: { readOnlyHint: true },
      inputSchema: z.object({
        message: z.string().optional().describe("Optional text to echo back"),
      }),
    },
    async ({ message }) => {
      const reply = message
        ? `pong from shop-stock-project (v3): ${message}`
        : "pong from shop-stock-project (v3)";
      return { content: [{ type: "text", text: reply }] };
    }
  );

  // Tool 1: check_stock (read-only)
  server.registerTool(
    "check_stock",
    {
      description: "Search products by name or SKU and check current stock quantities and prices",
      annotations: { readOnlyHint: true },
      inputSchema: z.object({
        search: z
          .string()
          .trim()
          .optional()
          .describe("Product name or SKU to search for (leave empty to list products)"),
        lowStockOnly: z
          .boolean()
          .optional()
          .describe("Set to true to show only products that are low on stock"),
      }),
    },
    async ({ search, lowStockOnly }) => {
      try {
        const params = new URLSearchParams({ limit: "20" });
        if (search) params.set("search", search);
        if (lowStockOnly) params.set("lowStock", "true");

        const res = await apiFn<{
          data: ProductDto[];
          pagination: { total: number };
        }>(`/products?${params.toString()}`);

        if (res.data.length === 0) {
          return {
            content: [{ type: "text", text: "No matching products found in the shop." }],
          };
        }

        const lines = res.data.map(
          (p) =>
            `• [#${p.id} | ${p.sku}] ${p.name} (${p.categoryName}) — Stock: ${p.quantity} units (reorder at ${p.reorderLevel}) | Price: ${formatBirr(p.priceCents)}${p.isLowStock ? " ⚠️ LOW STOCK" : ""}`
        );

        return {
          content: [
            {
              type: "text",
              text: `Found ${res.pagination.total} product(s):\n${lines.join("\n")}`,
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  // Tool 2: low_stock_report (read-only)
  server.registerTool(
    "low_stock_report",
    {
      description: "List all active products running low on stock along with supplier contact info",
      annotations: { readOnlyHint: true },
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const res = await apiFn<{
          totalLowStock: number;
          items: Array<{
            id: number;
            sku: string;
            name: string;
            categoryName: string;
            supplierName: string;
            supplierPhone: string;
            quantity: number;
            reorderLevel: number;
            shortfall: number;
          }>;
        }>("/reports/low-stock");

        if (res.totalLowStock === 0) {
          return {
            content: [{ type: "text", text: "All active products have healthy stock levels!" }],
          };
        }

        const lines = res.items.map(
          (item) =>
            `• [#${item.id} | ${item.sku}] ${item.name} — Only ${item.quantity} left (reorder level: ${item.reorderLevel}, short by ${item.shortfall}) | Supplier: ${item.supplierName} (${item.supplierPhone})`
        );

        return {
          content: [
            {
              type: "text",
              text: `⚠️ Low Stock Report (${res.totalLowStock} item(s) need restocking):\n${lines.join("\n")}`,
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  // Tool 3: sales_summary (read-only)
  server.registerTool(
    "sales_summary",
    {
      description: "Get total sales count, revenue, units sold, and daily breakdown for recent days",
      annotations: { readOnlyHint: true },
      inputSchema: z.object({
        days: z
          .number()
          .int()
          .min(1)
          .max(365)
          .default(30)
          .describe("How many recent days to include (default 30)"),
      }),
    },
    async ({ days }) => {
      try {
        const res = await apiFn<{
          days: number;
          totalSalesCount: number;
          totalRevenueCents: number;
          totalUnitsSold: number;
          daily: Array<{ date: string; salesCount: number; revenueCents: number }>;
        }>(`/reports/sales-summary?days=${days}`);

        const dailyLines =
          res.daily.length > 0
            ? res.daily
                .map(
                  (d) =>
                    `  - ${d.date}: ${d.salesCount} sale(s), ${formatBirr(d.revenueCents)}`
                )
                .join("\n")
            : "  (No sales recorded in this period)";

        return {
          content: [
            {
              type: "text",
              text:
                `📊 Sales Summary (Last ${res.days} days):\n` +
                `• Total Sales: ${res.totalSalesCount}\n` +
                `• Total Units Sold: ${res.totalUnitsSold}\n` +
                `• Total Revenue: ${formatBirr(res.totalRevenueCents)}\n` +
                `Daily Breakdown:\n${dailyLines}`,
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  // Tool 4: top_selling_products (read-only)
  server.registerTool(
    "top_selling_products",
    {
      description: "List the best-selling products ranked by units sold",
      annotations: { readOnlyHint: true },
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(5)
          .describe("Maximum number of top products to return (default 5)"),
        days: z
          .number()
          .int()
          .min(1)
          .max(365)
          .default(30)
          .describe("How many recent days to analyze (default 30)"),
      }),
    },
    async ({ limit, days }) => {
      try {
        const res = await apiFn<{
          days: number;
          products: Array<{
            productId: number;
            sku: string;
            name: string;
            unitsSold: number;
            revenueCents: number;
          }>;
        }>(`/reports/top-products?limit=${limit}&days=${days}`);

        if (res.products.length === 0) {
          return {
            content: [
              { type: "text", text: `No product sales found in the last ${days} days.` },
            ],
          };
        }

        const lines = res.products.map(
          (p, i) =>
            `${i + 1}. [#${p.productId} | ${p.sku}] ${p.name} — ${p.unitsSold} units sold (${formatBirr(p.revenueCents)})`
        );

        return {
          content: [
            {
              type: "text",
              text: `🏆 Top Selling Products (Last ${res.days} days):\n${lines.join("\n")}`,
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  // Tool 5: restock_product (write tool with safe Preview -> Confirm)
  server.registerTool(
    "restock_product",
    {
      description:
        "Add stock to a product. Call without confirm=true first to preview; pass confirm=true after user confirms to save.",
      annotations: { readOnlyHint: false, destructiveHint: false },
      inputSchema: z.object({
        productId: z.number().int().positive().describe("ID of the product to restock"),
        quantity: z.number().int().positive().describe("Number of units to add (must be > 0)"),
        reason: z
          .string()
          .trim()
          .min(2)
          .default("Supplier delivery restock")
          .describe("Reason for restocking"),
        confirm: z
          .boolean()
          .default(false)
          .describe("Set to true ONLY after the user approves the preview"),
      }),
    },
    async ({ productId, quantity, reason, confirm }) => {
      try {
        if (!confirm) {
          const product = await apiFn<ProductDto>(`/products/${productId}`);
          const projected = product.quantity + quantity;
          return {
            content: [
              {
                type: "text",
                text:
                  `📝 RESTOCK PREVIEW (Nothing saved yet!)\n` +
                  `• Product: [#${product.id} | ${product.sku}] ${product.name}\n` +
                  `• Current Stock: ${product.quantity} units\n` +
                  `• Adding: +${quantity} units\n` +
                  `• Projected Stock After: ${projected} units\n` +
                  `• Reason: ${reason}\n\n` +
                  `Ask the user to confirm, then call restock_product again with confirm=true.`,
              },
            ],
          };
        }

        const movement = await apiFn<{
          id: number;
          productId: number;
          productSku: string;
          productName: string;
          quantityChange: number;
          quantityAfter: number;
          reason: string | null;
        }>("/stock/movements", {
          method: "POST",
          body: JSON.stringify({
            productId,
            movementType: "in",
            quantityChange: quantity,
            reason,
          }),
        });

        return {
          content: [
            {
              type: "text",
              text:
                `✅ Restock Saved! (Movement #${movement.id})\n` +
                `• Product: [#${movement.productId} | ${movement.productSku}] ${movement.productName}\n` +
                `• Added: +${movement.quantityChange} units\n` +
                `• New Stock Level: ${movement.quantityAfter} units`,
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  // Tool 6: record_sale (write tool with safe Preview -> Confirm)
  server.registerTool(
    "record_sale",
    {
      description:
        "Record a customer sale. Call without confirm=true first to preview prices & stock check; pass confirm=true only after user confirms.",
      annotations: { readOnlyHint: false, destructiveHint: false },
      inputSchema: z.object({
        items: z
          .array(
            z.object({
              productId: z.number().int().positive().describe("Product ID"),
              quantity: z.number().int().positive().describe("Units to sell"),
            })
          )
          .min(1)
          .describe("List of products and quantities to sell"),
        notes: z.string().trim().optional().describe("Optional note for the receipt"),
        confirm: z
          .boolean()
          .default(false)
          .describe("Set to true ONLY after the user approves the sale preview"),
      }),
    },
    async ({ items, notes, confirm }) => {
      try {
        if (!confirm) {
          // Merge duplicate productIds just like the API does
          const merged = new Map<number, number>();
          for (const item of items) {
            merged.set(item.productId, (merged.get(item.productId) ?? 0) + item.quantity);
          }

          let totalCents = 0;
          let hasProblem = false;
          const previewLines: string[] = [];

          for (const [productId, qty] of merged.entries()) {
            const product = await apiFn<ProductDto>(`/products/${productId}`);
            const lineTotal = product.priceCents * qty;
            totalCents += lineTotal;

            if (!product.isActive) {
              hasProblem = true;
              previewLines.push(
                `• [#${product.id}] ${product.name}: ❌ INACTIVE (cannot be sold)`
              );
            } else if (product.quantity < qty) {
              hasProblem = true;
              previewLines.push(
                `• [#${product.id}] ${product.name}: ❌ INSUFFICIENT STOCK (requested ${qty}, only ${product.quantity} left)`
              );
            } else {
              previewLines.push(
                `• [#${product.id} | ${product.sku}] ${product.name}: ${qty} × ${formatBirr(product.priceCents)} = ${formatBirr(lineTotal)} (stock after: ${product.quantity - qty})`
              );
            }
          }

          return {
            content: [
              {
                type: "text",
                text:
                  `🧾 SALE PREVIEW (Nothing saved yet!)\n` +
                  `${previewLines.join("\n")}\n` +
                  `• Estimated Total: ${formatBirr(totalCents)}\n` +
                  (notes ? `• Notes: ${notes}\n` : "") +
                  (hasProblem
                    ? `\n⚠️ Cannot complete this sale because one or more items failed stock/active checks.`
                    : `\nAsk the user to confirm, then call record_sale again with confirm=true.`),
              },
            ],
          };
        }

        const sale = await apiFn<{
          id: number;
          totalCents: number;
          notes: string | null;
          items: Array<{
            productId: number;
            productSku: string;
            productName: string;
            quantity: number;
            unitPriceCents: number;
            lineTotalCents: number;
          }>;
        }>("/sales", {
          method: "POST",
          body: JSON.stringify({ items, notes }),
        });

        const itemLines = sale.items.map(
          (i) =>
            `• [#${i.productId} | ${i.productSku}] ${i.productName}: ${i.quantity} × ${formatBirr(i.unitPriceCents)} = ${formatBirr(i.lineTotalCents)}`
        );

        return {
          content: [
            {
              type: "text",
              text:
                `✅ Sale Recorded! (Receipt #${sale.id})\n` +
                `${itemLines.join("\n")}\n` +
                `• Total Paid: ${formatBirr(sale.totalCents)}` +
                (sale.notes ? `\n• Notes: ${sale.notes}` : ""),
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    }
  );

  // Bonus (PRD Should-Have): 1 Read-Only MCP Resource
  server.registerResource(
    "low-stock-snapshot",
    "shop://inventory/low-stock",
    {
      title: "Low Stock Inventory Snapshot",
      description: "Live JSON snapshot of shop products needing restock",
      mimeType: "application/json",
    },
    async (uri) => {
      const data = await apiFn("/reports/low-stock");
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(data, null, 2),
          },
        ],
      };
    }
  );

  // Bonus (PRD Should-Have): 1 Ready-Made MCP Prompt
  server.registerPrompt(
    "end_of_day_report",
    {
      title: "End-of-Day Shop Report",
      description: "Summarize today's sales, top-selling products, and urgent restocks",
    },
    async () => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              "Please prepare an end-of-day shop summary using our tools:\n" +
              "1. Call sales_summary (days=1 and days=7)\n" +
              "2. Call top_selling_products (limit=5, days=7)\n" +
              "3. Call low_stock_report\n" +
              "Then present a clear, owner-friendly daily summary with action items for tomorrow.",
          },
        },
      ],
    })
  );

  return server;
}