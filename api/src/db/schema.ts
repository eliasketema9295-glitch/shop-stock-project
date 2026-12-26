import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

// 1. Categories (e.g., Beverages, Snacks, Electronics)
export const categories = pgTable("categories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// 2. Suppliers (companies that supply our shop)
export const suppliers = pgTable("suppliers", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  phone: text("phone").notNull(),
  email: text("email").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// 3. Products (items we sell in the shop)
export const products = pgTable(
  "products",
  {
    id: serial("id").primaryKey(),
    sku: text("sku").notNull().unique(),
    name: text("name").notNull(),
    categoryId: integer("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "restrict" }),
    supplierId: integer("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "restrict" }),
    priceCents: integer("price_cents").notNull(),
    quantity: integer("quantity").notNull().default(0),
    reorderLevel: integer("reorder_level").notNull().default(5),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("products_category_idx").on(table.categoryId),
    index("products_supplier_idx").on(table.supplierId),
    check("products_price_non_negative", sql`${table.priceCents} >= 0`),
    check("products_quantity_non_negative", sql`${table.quantity} >= 0`),
    check("products_reorder_non_negative", sql`${table.reorderLevel} >= 0`),
  ]
);

// 4. Sales (each checkout receipt)
export const sales = pgTable(
  "sales",
  {
    id: serial("id").primaryKey(),
    totalCents: integer("total_cents").notNull(),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [check("sales_total_non_negative", sql`${table.totalCents} >= 0`)]
);

// 5. Sale Items (each product line inside a sale)
export const saleItems = pgTable(
  "sale_items",
  {
    id: serial("id").primaryKey(),
    saleId: integer("sale_id")
      .notNull()
      .references(() => sales.id, { onDelete: "cascade" }),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    lineTotalCents: integer("line_total_cents").notNull(),
  },
  (table) => [
    index("sale_items_sale_idx").on(table.saleId),
    index("sale_items_product_idx").on(table.productId),
    check("sale_items_qty_positive", sql`${table.quantity} > 0`),
    check("sale_items_unit_price_non_negative", sql`${table.unitPriceCents} >= 0`),
    check("sale_items_line_total_non_negative", sql`${table.lineTotalCents} >= 0`),
  ]
);

// 6. Stock Movements (history log of every stock change: in, out, adjustment)
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: serial("id").primaryKey(),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    saleId: integer("sale_id").references(() => sales.id, { onDelete: "set null" }),
    movementType: text("movement_type", { enum: ["in", "out", "adjustment"] }).notNull(),
    quantityChange: integer("quantity_change").notNull(),
    quantityAfter: integer("quantity_after").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("stock_movements_product_idx").on(table.productId),
    index("stock_movements_sale_idx").on(table.saleId),
    check("stock_movements_change_non_zero", sql`${table.quantityChange} <> 0`),
    check("stock_movements_after_non_negative", sql`${table.quantityAfter} >= 0`),
  ]
);

// 7. API Keys (stored hashed for security, never plain text)
export const apiKeys = pgTable("api_keys", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});