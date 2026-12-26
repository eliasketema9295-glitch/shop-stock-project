# Shop Stock & Sales Management System (Backend API + MCP Server)

A complete inventory and point-of-sale system for a small retail shop, built with **Fastify, Drizzle ORM, PostgreSQL, Zod, and the Model Context Protocol (MCP)** so an AI assistant (Claude Desktop) can manage stock and record sales safely.

> **Core Guarantee:** A sale or stock adjustment can **never** push product stock below zero.

---

## Architecture

Only the REST API reads or writes PostgreSQL. The MCP server communicates strictly over HTTP with an `x-api-key` header.

```mermaid
flowchart LR
    AI["Claude Desktop (AI Assistant)"] -->|MCP stdio| MCP["MCP Server (/mcp)"]
    MCP -->|HTTP + x-api-key| API["Fastify REST API (/api)"]
    API -->|Drizzle ORM + SQL| DB[("PostgreSQL 16")]
```

---

## Database ER Diagram

```mermaid
erDiagram
    categories ||--o{ products : contains
    suppliers ||--o{ products : supplies
    products ||--o{ sale_items : included_in
    sales ||--o{ sale_items : has
    products ||--o{ stock_movements : tracks
    sales ||--o{ stock_movements : triggers

    categories {
        serial id PK
        text name UK
        timestamptz created_at
    }
    suppliers {
        serial id PK
        text name
        text phone
        text email UK
        timestamptz created_at
    }
    products {
        serial id PK
        text sku UK
        text name
        int category_id FK
        int supplier_id FK
        int price_cents
        int quantity
        int reorder_level
        boolean is_active
        timestamptz created_at
        timestamptz updated_at
    }
    sales {
        serial id PK
        int total_cents
        text notes
        timestamptz created_at
    }
    sale_items {
        serial id PK
        int sale_id FK
        int product_id FK
        int quantity
        int unit_price_cents
        int line_total_cents
    }
    stock_movements {
        serial id PK
        int product_id FK
        int sale_id FK
        text movement_type
        int quantity_change
        int quantity_after
        text reason
        timestamptz created_at
    }
    api_keys {
        serial id PK
        text name
        text key_prefix
        text key_hash UK
        timestamptz created_at
        timestamptz revoked_at
    }
```

---

## Key Engineering Choices

- **No Negative Stock:** Enforced atomically inside PostgreSQL transactions using conditional `UPDATE ... WHERE quantity >= requested` plus `CHECK (quantity >= 0)` database constraints.
- **Integer Money (`price_cents`):** Prices and totals are stored as whole integer cents (`45000` = `450.00 ETB`) to prevent floating-point rounding errors. The API owns all price calculations.
- **Hashed API Keys:** All protected routes require `x-api-key`; keys are hashed with SHA-256 in `api_keys` (returns `401 Unauthorized` when missing or invalid).
- **Safe Write Pattern in MCP:** `record_sale` and `restock_product` run in **Preview mode** first (`confirm=false`) and only save to the database when called with `confirm=true`.
- **Synthetic Data Only:** Seeded via `@faker-js/faker`—zero real customer data or live secrets.

---

## Setup Instructions

### 1. Configure Environment Variables
Copy `.env.example` to `.env` in the project root and set your local values:
```bash
cp .env.example .env
```

### 2. Start PostgreSQL and the REST API (One Command)
```bash
docker compose up -d
```
Swagger API documentation is available at: **`http://127.0.0.1:3000/docs`**

### 3. Seed Fake Shop Data
```bash
cd api
npm ci
npm run seed
```

### 4. Build the MCP Server
```bash
cd ../mcp
npm ci
npm run build
```

### 5. Connect to Claude Desktop
Add this entry to `claude_desktop_config.json` (update the path to match your machine):
```json
{
  "mcpServers": {
    "shop-stock-v3": {
      "command": "node",
      "args": [
        "D:\\shop-stock-project\\mcp\\dist\\server.js"
      ]
    }
  }
}
```
Restart Claude Desktop completely and start chatting!

---

## API Overview

| Method & Path | Description | Auth |
|---|---|---|
| `GET /health` | Health check | Public |
| `GET /categories`, `POST /categories` | List & create categories | `x-api-key` |
| `GET /suppliers`, `POST /suppliers`, `PATCH /suppliers/:id` | Manage suppliers | `x-api-key` |
| `GET /products`, `GET /products/:id`, `POST /products`, `PATCH /products/:id` | Manage products (search, pagination, low-stock filter) | `x-api-key` |
| `GET /stock/movements`, `POST /stock/movements` | Restock (`in`), adjust stock, view movement log | `x-api-key` |
| `GET /sales`, `GET /sales/:id`, `POST /sales` | Record sales atomically & view receipts | `x-api-key` |
| `GET /reports/low-stock` | Products at or below reorder level with supplier info | `x-api-key` |
| `GET /reports/sales-summary` | Revenue, sales count, units sold & daily breakdown | `x-api-key` |
| `GET /reports/top-products` | Top-selling products ranked by units sold | `x-api-key` |

---

## MCP Tools, Resource & Prompt

| Name | Type | Description |
|---|---|---|
| `ping` | Tool (Read-only) | Verify MCP server connectivity |
| `check_stock` | Tool (Read-only) | Search products by name/SKU or filter low-stock items |
| `low_stock_report` | Tool (Read-only) | List low-stock products with supplier contact info |
| `sales_summary` | Tool (Read-only) | View sales totals, revenue & daily breakdown |
| `top_selling_products` | Tool (Read-only) | Rank best-selling products by units sold |
| `restock_product` | Tool (Write, Preview/Confirm) | Preview adding stock, then save with `confirm=true` |
| `record_sale` | Tool (Write, Preview/Confirm) | Preview receipt & stock check, then save with `confirm=true` |
| `shop://inventory/low-stock` | Resource | Live JSON snapshot of low-stock products |
| `end_of_day_report` | Prompt | Owner-friendly daily sales & restock workflow |

---

## Example Prompts ("Ask Claude...")

- *"Check the stock of coffee and tell me how many units are left."*
- *"Show me the low stock report with supplier phone numbers."*
- *"Show me the sales summary and top 5 selling products for the last 30 days."*
- *"Preview selling 2 units of Roasted Coffee Beans 500g (product #1)."* -> *"Yes, confirm."*
- *"Preview restocking product #8 (Laundry Soap Bar) by 15 units."* -> *"Confirm."*

---

## Running Tests

```bash
# API tests (7 tests — requires PostgreSQL running)
cd api
npm run typecheck
npm test

# MCP tests (9 mocked tests — no database needed)
cd ../mcp
npm run typecheck
npm test
```

---

## Demo

Open `index.html` in a browser for an interactive presentation, or run `docker compose up -d` + Claude Desktop for a live walkthrough.

---

## Built by Doxa Labs interns

- **Elias Ketema**
- **Dawit Sisay**