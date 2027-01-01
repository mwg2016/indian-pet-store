import { z } from "zod";
import { all, audit, type Ctx, first, requirePerm, run } from "../lib/context";
import { sha256Hex } from "../lib/crypto";
import { AppError, invalid, mapDbError } from "../lib/errors";
import { nowIso } from "../lib/time";
import * as approvals from "../services/approvals";
import * as authSvc from "../services/auth";
import * as campaigns from "../services/campaigns";
import * as catalog from "../services/catalog";
import * as customers from "../services/customers";
import * as delivery from "../services/delivery";
import * as discounts from "../services/discounts";
import * as housekeeping from "../services/housekeeping";
import { dailyUsage } from "../services/usage";
import * as inventory from "../services/inventory";
import * as messaging from "../services/messaging";
import * as orders from "../services/orders";
import * as payments from "../services/payments";
import * as reminders from "../services/reminders";
import * as reports from "../services/reports";
import * as visitors from "../services/visitors";
import * as settings from "../services/settings";

/**
 * Single registry of business operations. The admin panel calls them over /api/admin/op/:name
 * and the MCP server exposes the `mcp` subset as tools — same validation, permission checks,
 * audit and idempotency for both. Permission checks live inside the services (server-side).
 */
export type Domain = "catalog" | "customers" | "orders" | "discounts" | "reminders" | "whatsapp" | "reports" | "settings" | "admin";

export interface Op<I extends z.ZodType = z.ZodType> {
  title: string;
  description: string;
  domain: Domain;
  input: I;
  write: boolean;
  destructive?: boolean;
  mcp?: boolean; // exposed as an MCP tool (default true)
  run: (ctx: Ctx, input: z.infer<I>) => Promise<unknown>;
}

const op = <I extends z.ZodType>(o: Op<I>): Op<I> => o;
const id = (name = "id") => z.object({ [name]: z.number().int().positive() });
const orderRef = { order_id: z.number().int().optional(), order_number: z.string().max(40).optional() };
const page = { page: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(100).optional() };
const dateRange = { from: z.string().optional().describe("ISO date-time, inclusive"), to: z.string().optional().describe("ISO date-time, exclusive") };

async function confirmMerge(ctx: Ctx, i: { keep_id: number; merge_id: number; approval_token?: string; approval_id?: number }): Promise<unknown> {
  const s = await settings.getSettings(ctx.db);
  const claim = await approvals.claimApproval(ctx, { token: i.approval_token, id: i.approval_id }, "customer_merge", { mcpConfirmMode: s.messaging.mcp_confirm_mode });
  if (claim.alreadyExecuted) return claim.result;
  if (claim.payload.keep_id !== i.keep_id || claim.payload.merge_id !== i.merge_id) throw invalid("Token does not match these customers");
  const result = await customers.executeMerge(ctx, i.keep_id, i.merge_id);
  await approvals.finishApproval(ctx, claim.row.id, true, { kept: i.keep_id, merged: i.merge_id });
  return result;
}

export const OPS = {
  // ───────────── Products / stock ─────────────
  list_products: op({
    title: "List products", domain: "catalog", write: false,
    description: "Search and filter products (by name/brand/SKU, status, category, pet type, medicine class, availability) with pagination. Prices are in paise.",
    input: catalog.ProductListInput,
    run: (ctx, i) => catalog.listProducts(ctx, i),
  }),
  get_product: op({
    title: "Get product", domain: "catalog", write: false,
    description: "Full product detail: variants (SKU, MRP, price, stock on hand/reserved/available, expiry), images and reminder rules. Look up by id, slug or SKU.",
    input: z.object({ id: z.number().int().optional(), slug: z.string().optional(), sku: z.string().optional() }),
    run: (ctx, i) => catalog.getProduct(ctx, i),
  }),
  create_product: op({
    title: "Create product", domain: "catalog", write: true,
    description: "Create a product (as draft) with optional variants. Money in paise, GST in basis points. Regulated medicine classes stay unpublishable until compliance approval.",
    input: catalog.ProductInput.extend({ publish: z.boolean().optional().describe("Publish immediately if allowed") }),
    run: (ctx, i) => catalog.createProduct(ctx, { ...i, status: i.publish ? "published" : "draft" }),
  }),
  update_product: op({
    title: "Update product", domain: "catalog", write: true,
    description: "Edit product fields (name, brand, category, pet type, description, tags, medicine class, storage, HSN, GST). Use manage_variants for prices/SKUs and adjust_inventory for stock.",
    input: z.object({ product_id: z.number().int(), patch: catalog.ProductPatch }),
    run: (ctx, i) => catalog.updateProduct(ctx, i.product_id, i.patch),
  }),
  archive_product: op({
    title: "Publish / unpublish / archive product", domain: "catalog", write: true,
    description: "Change a product's status: publish, unpublish (back to draft), archive or unarchive.",
    input: z.object({ product_id: z.number().int(), action: z.enum(["archive", "unarchive", "publish", "unpublish"]).default("archive") }),
    run: (ctx, i) => catalog.setProductStatus(ctx, i.product_id, i.action),
  }),
  delete_product: op({
    title: "Delete product", domain: "catalog", write: true, destructive: true,
    description: "Delete a product for good: its sizes, photos, stock batches and history. Refused for a product that is in any order (archive it instead). Owner and admin only.",
    input: id("product_id"),
    run: (ctx, i) => catalog.deleteProduct(ctx, i.product_id),
  }),
  bulk_delete_products: op({
    title: "Bulk delete products", domain: "catalog", write: true, destructive: true,
    description: "Delete up to 50 products for good. Products that are in an order are kept and listed with the reason (archive those). Owner and admin only.",
    input: z.object({ product_ids: z.array(z.number().int()).min(1).max(50) }),
    run: (ctx, i) => catalog.deleteProducts(ctx, i.product_ids),
  }),
  duplicate_product: op({
    title: "Duplicate product", domain: "catalog", write: true,
    description: "Copy a product and its variants (new SKUs, zero stock) as a draft.",
    input: id("product_id"),
    run: (ctx, i) => catalog.duplicateProduct(ctx, i.product_id),
  }),
  bulk_archive_products: op({
    title: "Bulk archive products", domain: "catalog", write: true, destructive: true,
    description: "Archive many products. Without approval_token returns a preview + approval token; a person must approve before it runs.",
    input: z.object({ product_ids: z.array(z.number().int()).min(1).max(200), approval_token: z.string().optional() }),
    run: async (ctx, i) => {
      requirePerm(ctx, "catalog:write");
      if (!i.approval_token) {
        const rows = await all<any>(ctx.db, `SELECT id, name, status FROM products WHERE id IN (${i.product_ids.map(() => "?").join(",")})`, ...i.product_ids);
        return { preview: rows, ...(await approvals.createApproval(ctx, { action: "bulk_archive", resourceType: "product", resourceId: i.product_ids.slice(0, 10).join(","), payload: { product_ids: i.product_ids }, summary: `Archive ${rows.length} products` })) };
      }
      const s = await settings.getSettings(ctx.db);
      const claim = await approvals.claimApproval(ctx, { token: i.approval_token }, "bulk_archive", { mcpConfirmMode: s.messaging.mcp_confirm_mode });
      if (claim.alreadyExecuted) return claim.result;
      for (const pid of claim.payload.product_ids as number[]) await catalog.setProductStatus(ctx, pid, "archive");
      const result = { archived: claim.payload.product_ids.length };
      await approvals.finishApproval(ctx, claim.row.id, true, result);
      return result;
    },
  }),
  bulk_publish_products: op({
    title: "Bulk publish / unpublish products", domain: "catalog", write: true,
    description: "Publish (show on the store) or unpublish (back to draft) up to 200 products at once, each by the same rules as publishing one. Products already in that state are left alone, archived ones are skipped, and any that may not be published (such as an unclassified medicine) come back in `failed` with the reason.",
    input: z.object({ product_ids: z.array(z.number().int()).min(1).max(200), action: z.enum(["publish", "unpublish"]).default("publish") }),
    run: (ctx, i) => catalog.bulkSetProductStatus(ctx, i.product_ids, i.action),
  }),
  list_categories: op({
    title: "List categories", domain: "catalog", write: false,
    description: "All categories with product counts.",
    input: z.object({ include_inactive: z.boolean().optional() }),
    run: (ctx, i) => (requirePerm(ctx, "catalog:read"), catalog.listCategories(ctx, i)),
  }),
  manage_category: op({
    title: "Create/update/(de)activate category", domain: "catalog", write: true,
    description: "Create, update, deactivate or activate a category.",
    input: catalog.CategoryInput,
    run: (ctx, i) => catalog.manageCategory(ctx, i),
  }),
  manage_variants: op({
    title: "Manage variants", domain: "catalog", write: true,
    description: "Create, update (price/MRP/title/barcode/threshold), deactivate or activate a variant (pack size/SKU). Stock changes go through adjust_inventory.",
    input: catalog.VariantManageInput,
    run: (ctx, i) => catalog.manageVariant(ctx, i),
  }),
  set_reminder_rule: op({
    title: "Set replenishment reminder rule", domain: "catalog", write: true,
    description: "Enable/disable replenishment reminders for a product or a specific variant: expected duration (days), lead days, repeat allowed, template. Medicine reminders remain internal-only.",
    input: catalog.ReminderRuleInput,
    run: (ctx, i) => catalog.setReminderRule(ctx, i),
  }),
  adjust_inventory: op({
    title: "Adjust inventory", domain: "catalog", write: true,
    description: "Add or remove stock for a SKU with a reason (receive, adjustment, damage, expiry, correction, return); optional batch/lot with expiry. Cannot go negative or below reserved stock.",
    input: inventory.AdjustInput,
    run: (ctx, i) => inventory.adjustInventory(ctx, i),
  }),
  get_low_stock: op({
    title: "Low stock & expiry warnings", domain: "catalog", write: false,
    description: "Variants that are out of stock, below their low-stock threshold, expired or expiring within 30 days.",
    input: z.object({ limit: z.number().int().min(1).max(500).optional() }),
    run: (ctx, i) => inventory.lowStock(ctx, i),
  }),
  list_inventory_movements: op({
    title: "Inventory movement history", domain: "catalog", write: false,
    description: "Stock movements (reserve, commit, release, adjustments) newest first.",
    input: z.object({ variant_id: z.number().int().optional(), ...page }),
    run: (ctx, i) => inventory.listMovements(ctx, i),
  }),
  list_batches: op({
    title: "Inventory batches", domain: "catalog", write: false,
    description: "Batches/lots for a variant with expiry dates.",
    input: id("variant_id"),
    run: (ctx, i) => inventory.listBatches(ctx, i.variant_id),
  }),
  commit_product_photos: op({
    title: "Add uploaded photos", domain: "catalog", write: true, mcp: false,
    description: "Add a product's uploaded photos and description pictures to the images repository in one commit, and the photos to the product.",
    input: catalog.ProductFilesInput,
    run: (ctx, i) => catalog.commitProductFiles(ctx, i),
  }),
  update_product_image: op({
    title: "Set photo alt text", domain: "catalog", write: true,
    description: "Set a product photo's alt text (what screen readers read out; empty = the product name). Up to 200 characters.",
    input: z.object({ image_id: z.number().int().positive(), alt: z.string().max(300) }),
    run: (ctx, i) => catalog.setProductImageAlt(ctx, i.image_id, i.alt),
  }),
  remove_product_image: op({
    title: "Remove product image", domain: "catalog", write: true, mcp: false,
    description: "Delete a product image.",
    input: id("image_id"),
    run: (ctx, i) => catalog.removeProductImage(ctx, i.image_id),
  }),

  // ───────────── Customers ─────────────
  list_customers: op({
    title: "List customers", domain: "customers", write: false,
    description: "Search customers by name/phone/email, tag, group or segment filters. Phone/email are masked unless the caller has the customers.pii scope.",
    input: customers.CustomerListInput,
    run: (ctx, i) => customers.listCustomers(ctx, i),
  }),
  get_customer: op({
    title: "Get customer", domain: "customers", write: false,
    description: "Customer profile: addresses, pets, tags, groups, consent state, recent orders and reminders. Look up by id or phone.",
    input: z.object({ id: z.number().int().optional(), phone: z.string().optional() }),
    run: (ctx, i) => customers.getCustomer(ctx, i),
  }),
  create_customer: op({
    title: "Create customer", domain: "customers", write: true,
    description: "Create a customer from mobile number + name (email, address, tags optional). Searches first: if the normalized number exists, the existing customer is returned instead of a duplicate.",
    input: customers.CustomerCreateInput,
    run: (ctx, i) => customers.createCustomer(ctx, i),
  }),
  update_customer: op({
    title: "Update customer", domain: "customers", write: true,
    description: "Edit name, email, notes; changing the phone number requires phone_change_verified=true and fails if another customer has it (use merge_customers).",
    input: z.object({ customer_id: z.number().int(), patch: customers.CustomerPatch }),
    run: (ctx, i) => customers.updateCustomer(ctx, i.customer_id, i.patch),
  }),
  add_customer_address: op({
    title: "Add customer address", domain: "customers", write: true,
    description: "Add a delivery address to a customer.",
    input: z.object({ customer_id: z.number().int(), address: customers.AddressInput, make_default: z.boolean().optional() }),
    run: (ctx, i) => customers.addCustomerAddress(ctx, i.customer_id, i.address, i.make_default),
  }),
  manage_pet: op({
    title: "Add/remove pet profile", domain: "customers", write: true,
    description: "Optional pet profiles (name, species, age range). No medical history.",
    input: customers.PetInput,
    run: (ctx, i) => customers.managePet(ctx, i),
  }),
  merge_customers: op({
    title: "Merge duplicate customers", domain: "customers", write: true, destructive: true,
    description: "mode=preview shows what moves and returns an approval token; mode=confirm with that token merges (after human approval). Orders, addresses, pets, tags, groups and reminders move to keep_id.",
    input: z.object({ keep_id: z.number().int(), merge_id: z.number().int(), mode: z.enum(["preview", "confirm"]), approval_token: z.string().optional(), approval_id: z.number().int().optional() }),
    run: async (ctx, i) => {
      if (i.mode === "preview") {
        const preview = await customers.previewMerge(ctx, i.keep_id, i.merge_id);
        return { preview, ...(await approvals.createApproval(ctx, { action: "customer_merge", resourceType: "customer", resourceId: i.keep_id, payload: { keep_id: i.keep_id, merge_id: i.merge_id }, summary: `Merge customer #${i.merge_id} into #${i.keep_id}` })) };
      }
      return confirmMerge(ctx, i);
    },
  }),
  manage_tags: op({
    title: "Add/remove customer tags", domain: "customers", write: true,
    description: "Add and/or remove tags on one or more customers.",
    input: customers.TagsInput,
    run: (ctx, i) => customers.manageTags(ctx, i),
  }),
  manage_groups: op({
    title: "Manage customer groups", domain: "customers", write: true,
    description: "List, create, rename or delete manual groups (e.g. dog owners) and add/remove members.",
    input: customers.GroupInput,
    run: (ctx, i) => customers.manageGroups(ctx, i),
  }),
  preview_segment: op({
    title: "Preview segment", domain: "customers", write: false,
    description: "Count customers matching segment filters (category purchased, last order date, location, order value, tags, groups) and how many have marketing consent.",
    input: customers.SegmentFilter,
    run: (ctx, i) => customers.previewSegment(ctx, i),
  }),
  list_segments: op({
    title: "List saved segments", domain: "customers", write: false,
    description: "Saved customer filters.",
    input: z.object({}),
    run: (ctx) => customers.listSegments(ctx),
  }),
  save_segment: op({
    title: "Save segment", domain: "customers", write: true,
    description: "Create, update or delete a saved filter.",
    input: customers.SegmentSaveInput,
    run: (ctx, i) => customers.saveSegment(ctx, i),
  }),
  update_notification_preferences: op({
    title: "Record notification opt-out", domain: "customers", write: true,
    description: "Record a customer's notification choice with evidence. Over MCP only opt-OUTs are accepted; consent is never fabricated — opt-ins come from the customer (checkout, preference link, WhatsApp START).",
    input: customers.PreferencesInput,
    run: (ctx, i) => customers.updateNotificationPreferences(ctx, i),
  }),
  erase_customer: op({
    title: "Erase customer (privacy request)", domain: "customers", write: true, destructive: true, mcp: false,
    description: "Anonymize a customer's personal data on request, keeping legally required order records.",
    input: z.object({ customer_id: z.number().int(), reason: z.string().min(5).max(300) }),
    run: (ctx, i) => customers.eraseCustomer(ctx, i.customer_id, i.reason),
  }),

  // ───────────── Orders / payments ─────────────
  list_orders: op({
    title: "List orders", domain: "orders", write: false,
    description: "Search/filter orders by status, payment, source, date range, customer, COD outstanding or pending prescription review.",
    input: orders.OrderListInput,
    run: (ctx, i) => orders.listOrders(ctx, i),
  }),
  get_order: op({
    title: "Get order", domain: "orders", write: false,
    description: "Order detail: items (snapshots), totals, customer, address, status timeline, notes, payments, refunds, allowed next statuses and version (for optimistic locking).",
    input: z.object(orderRef),
    run: (ctx, i) => orders.getOrder(ctx, i),
  }),
  create_order: op({
    title: "Create order (phone/walk-in)", domain: "orders", write: true,
    description: "Create an order for a customer (by customer_id or name+phone) using the same pricing, stock reservation, discount and delivery validation as the website.",
    input: orders.StaffOrderInput,
    run: (ctx, i) => orders.createStaffOrder(ctx, i),
  }),
  update_order_status: op({
    title: "Update order status", domain: "orders", write: true,
    description: "Move an order through placed → confirmed → processing → out_for_delivery → delivered → completed (for store-pickup orders out_for_delivery means ready for pickup and delivered means collected; they may go to delivered any time after confirmation), or cancel / return. Invalid transitions are refused; stock is committed/released exactly once; permitted WhatsApp updates are queued once per event.",
    input: orders.TransitionInput,
    run: (ctx, i) => orders.transitionOrder(ctx, i),
  }),
  add_order_note: op({
    title: "Add internal order note", domain: "orders", write: true,
    description: "Add an internal (staff-only) note to an order.",
    input: z.object({ ...orderRef, note: z.string().min(1).max(1000) }),
    run: (ctx, i) => orders.addOrderNote(ctx, i),
  }),
  update_delivery_info: op({
    title: "Update delivery details", domain: "orders", write: true,
    description: "Set tracking number, driver name/phone or estimated window.",
    input: orders.DeliveryInfoInput,
    run: (ctx, i) => orders.updateDeliveryInfo(ctx, i),
  }),
  review_prescription: op({
    title: "Approve/reject prescription", domain: "orders", write: true, mcp: false,
    description: "Authorized prescription review for orders containing prescription-only items.",
    input: z.object({ order_id: z.number().int(), decision: z.enum(["approve", "reject"]), note: z.string().min(3).max(500) }),
    run: (ctx, i) => orders.reviewPrescription(ctx, i),
  }),
  record_cod_collection: op({
    title: "Record COD collection", domain: "orders", write: true,
    description: "Record cash/UPI/card collected on delivery for a COD or manual-payment order (amount in paise). Cannot exceed the outstanding balance.",
    input: payments.CodInput,
    run: (ctx, i) => payments.recordCodCollection(ctx, i),
  }),
  preview_refund: op({
    title: "Preview refund", domain: "orders", write: true,
    description: "Validate a refund (amount ≤ paid − refunded) and return an immutable preview + approval token. Nothing is refunded yet.",
    input: payments.RefundPreviewInput,
    run: (ctx, i) => payments.previewRefund(ctx, i),
  }),
  confirm_refund: op({
    title: "Confirm refund (owner approval)", domain: "orders", write: true, destructive: true,
    description: "Execute a previewed refund exactly once. Requires owner/admin approval of the preview in the admin panel (Approvals) unless the owner enabled client confirmation.",
    input: z.object({ approval_token: z.string().optional(), approval_id: z.number().int().optional() }),
    run: (ctx, i) => payments.confirmRefund(ctx, i),
  }),
  list_payments: op({
    title: "List payments", domain: "orders", write: false,
    description: "Payments (Razorpay, COD collections) with filters.",
    input: z.object({ order_id: z.number().int().optional(), provider: z.string().optional(), status: z.string().optional(), ...dateRange, ...page }),
    run: (ctx, i) => payments.listPayments(ctx, i),
  }),

  // ───────────── Discounts ─────────────
  list_discounts: op({
    title: "List discounts", domain: "discounts", write: false,
    description: "Coupon codes and automatic discounts with usage.",
    input: z.object({ active_only: z.boolean().optional() }),
    run: (ctx, i) => discounts.listDiscounts(ctx, i),
  }),
  create_discount: op({
    title: "Create discount", domain: "discounts", write: true,
    description: "Percent (basis points) or fixed (paise) discount; coupon or automatic; dates, min order, product/category/group eligibility, usage caps, stacking. With gift_variant_id: a free gift on orders above min_order_paise. Regulated items excluded by default.",
    input: discounts.DiscountInput,
    run: (ctx, i) => discounts.createDiscount(ctx, i),
  }),
  update_discount: op({
    title: "Update discount", domain: "discounts", write: true,
    description: "Edit a discount.",
    input: z.object({ discount_id: z.number().int(), patch: discounts.DiscountPatch }),
    run: (ctx, i) => discounts.updateDiscount(ctx, i.discount_id, i.patch),
  }),
  disable_discount: op({
    title: "Disable discount", domain: "discounts", write: true,
    description: "Deactivate a discount immediately.",
    input: id("discount_id"),
    run: (ctx, i) => discounts.disableDiscount(ctx, i.discount_id),
  }),

  // ───────────── Reminders ─────────────
  list_reminders: op({
    title: "List reminders", domain: "reminders", write: false,
    description: "Replenishment reminders filtered by status (scheduled, due, queued, sent, failed, cancelled, internal_review…), customer, product or date.",
    input: reminders.ReminderListInput,
    run: (ctx, i) => reminders.listReminders(ctx, i),
  }),
  create_reminder: op({
    title: "Create reminder", domain: "reminders", write: true,
    description: "Create a replenishment reminder for a customer and SKU. Only for customers who opted in to reminders. Due = delivered date + duration − lead days (IST).",
    input: reminders.ReminderCreateInput,
    run: (ctx, i) => reminders.createReminder(ctx, i),
  }),
  reschedule_reminder: op({
    title: "Reschedule reminder", domain: "reminders", write: true,
    description: "Move a reminder to a new IST date.",
    input: z.object({ reminder_id: z.number().int(), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.string().max(300).optional() }),
    run: (ctx, i) => reminders.reminderAction(ctx, { ...i, action: "reschedule" }),
  }),
  cancel_reminder: op({
    title: "Cancel reminder", domain: "reminders", write: true,
    description: "Cancel a pending reminder (also suppresses a queued send).",
    input: z.object({ reminder_id: z.number().int(), reason: z.string().max(300).optional() }),
    run: (ctx, i) => reminders.reminderAction(ctx, { ...i, action: "cancel" }),
  }),
  reminder_action: op({
    title: "Pause/resume/mark handled", domain: "reminders", write: true,
    description: "Pause, resume or mark an internal-review reminder as handled.",
    input: reminders.ReminderActionInput,
    run: (ctx, i) => reminders.reminderAction(ctx, i),
  }),
  get_reminder_stats: op({
    title: "Reminder stats", domain: "reminders", write: false,
    description: "Counts: due now, scheduled, sent and converted in the last 30 days, failed, awaiting internal review.",
    input: z.object({}),
    run: async (ctx) => (requirePerm(ctx, "reminders:read"), reminders.reminderStats(ctx.db)),
  }),
  get_preference_link: op({
    title: "Customer preference link", domain: "customers", write: true, mcp: false,
    description: "Signed self-service link (valid 180 days) the customer can open to choose WhatsApp updates, reminders and offers themselves. Prefer this over recording an opt-in for them.",
    input: z.object({ customer_id: z.number().int() }),
    run: async (ctx, i) => {
      requirePerm(ctx, "customers:write");
      const c = await first<{ id: number; status: string }>(ctx.db, "SELECT id, status FROM customers WHERE id = ?", i.customer_id);
      if (!c || c.status !== "active") throw new AppError("NOT_FOUND", "Customer not found");
      await audit(ctx, { action: "customer.preference_link", resourceType: "customer", resourceId: c.id });
      return { url: await messaging.preferenceLink(ctx.env, c.id), expires_in_days: 180 };
    },
  }),
  get_reminder_history: op({
    title: "Reminder history", domain: "reminders", write: false,
    description: "Reminders with send attempts, messages, errors and audit trail for a reminder or customer.",
    input: z.object({ reminder_id: z.number().int().optional(), customer_id: z.number().int().optional() }),
    run: (ctx, i) => reminders.reminderHistory(ctx, i),
  }),

  // ───────────── WhatsApp ─────────────
  list_templates: op({
    title: "List WhatsApp templates", domain: "whatsapp", write: false,
    description: "Approved WhatsApp templates (name, language, category, purpose, variables, preview).",
    input: z.object({ purpose: z.string().optional(), approved_only: z.boolean().optional() }),
    run: (ctx, i) => messaging.listTemplates(ctx, i),
  }),
  upsert_template: op({
    title: "Register template", domain: "whatsapp", write: true, mcp: false,
    description: "Register a template that Meta has approved (approval itself happens in WhatsApp Manager).",
    input: messaging.TemplateInput,
    run: (ctx, i) => messaging.upsertTemplate(ctx, i),
  }),
  list_conversations: op({
    title: "List WhatsApp conversations", domain: "whatsapp", write: false,
    description: "Inbox conversations with unread counts and whether the 24h service window is open.",
    input: z.object({ unread_only: z.boolean().optional(), q: z.string().optional(), ...page }),
    run: (ctx, i) => messaging.listConversations(ctx, i),
  }),
  get_conversation: op({
    title: "Get conversation", domain: "whatsapp", write: false,
    description: "Message history for a conversation (or a customer's conversation). Marks it read.",
    input: z.object({ conversation_id: z.number().int().optional(), customer_id: z.number().int().optional(), mark_read: z.boolean().optional() }),
    run: (ctx, i) => messaging.getConversation(ctx, i),
  }),
  send_permitted_reply: op({
    title: "Send WhatsApp reply", domain: "whatsapp", write: true,
    description: "Free-form reply, only within the 24-hour window after the customer's last message. AI clients cannot send medicine-related content.",
    input: messaging.ReplyInput,
    run: (ctx, i) => messaging.sendPermittedReply(ctx, i),
  }),
  list_campaigns: op({
    title: "List campaigns", domain: "whatsapp", write: false,
    description: "Campaigns with status and counts.",
    input: z.object({ status: z.string().optional(), ...page }),
    run: (ctx, i) => campaigns.listCampaigns(ctx, i),
  }),
  get_campaign: op({
    title: "Get campaign", domain: "whatsapp", write: false,
    description: "Campaign detail.",
    input: id("campaign_id"),
    run: (ctx, i) => campaigns.getCampaign(ctx, i.campaign_id),
  }),
  draft_campaign: op({
    title: "Draft campaign", domain: "whatsapp", write: true,
    description: "Create/edit a draft WhatsApp campaign: approved marketing template, audience (filters or saved segment), static variables, recipient cap and budget cap. Nothing is sent.",
    input: campaigns.CampaignDraftInput,
    run: (ctx, i) => campaigns.draftCampaign(ctx, i),
  }),
  preview_campaign: op({
    title: "Preview campaign", domain: "whatsapp", write: true,
    description: "Eligible audience (marketing opt-ins only), suppressed count, estimated cost, sample message; returns an approval token. Still sends nothing.",
    input: id("campaign_id"),
    run: (ctx, i) => campaigns.previewCampaign(ctx, i.campaign_id),
  }),
  test_campaign: op({
    title: "Send test message", domain: "whatsapp", write: true,
    description: "Send the campaign template to the store's own number (or a staff-tagged customer).",
    input: z.object({ campaign_id: z.number().int(), phone: z.string().optional() }),
    run: (ctx, i) => campaigns.testCampaign(ctx, i.campaign_id, i.phone),
  }),
  confirm_campaign: op({
    title: "Confirm campaign send (owner approval)", domain: "whatsapp", write: true, destructive: true,
    description: "Schedule a previewed campaign. Requires explicit owner/admin approval of the preview; recipients are re-checked for consent at send time and sent in bounded batches.",
    input: z.object({ approval_token: z.string().optional(), approval_id: z.number().int().optional() }),
    run: (ctx, i) => campaigns.confirmCampaign(ctx, i),
  }),
  pause_campaign: op({
    title: "Pause / resume / cancel campaign", domain: "whatsapp", write: true,
    description: "Pause or cancel a sending/scheduled campaign (resume needs send approval permission).",
    input: z.object({ campaign_id: z.number().int(), action: z.enum(["pause", "resume", "cancel"]).default("pause") }),
    run: (ctx, i) => campaigns.setCampaignState(ctx, i.campaign_id, i.action),
  }),
  get_campaign_report: op({
    title: "Campaign report", domain: "whatsapp", write: false,
    description: "Queued, sent, delivered, read, failed, skipped, opt-outs and estimated spend.",
    input: z.object({ campaign_id: z.number().int(), include_recipients: z.boolean().optional() }),
    run: (ctx, i) => campaigns.campaignReport(ctx, i.campaign_id, i),
  }),
  list_outbox: op({
    title: "Message queue", domain: "whatsapp", write: false, mcp: false,
    description: "Outbox jobs (pending, failed, dead-letter, ambiguous).",
    input: z.object({ status: z.string().optional(), ...page }),
    run: (ctx, i) => messaging.listOutbox(ctx, i),
  }),
  retry_outbox_job: op({
    title: "Retry message", domain: "whatsapp", write: true, mcp: false,
    description: "Safely retry a failed send (ambiguous sends need confirm_not_delivered).",
    input: z.object({ job_id: z.number().int(), confirm_not_delivered: z.boolean().optional() }),
    run: (ctx, i) => messaging.retryOutboxJob(ctx, i.job_id, i),
  }),

  // ───────────── Reporting / settings ─────────────
  get_admin_badges: op({
    title: "Admin menu counters", domain: "reports", write: false, mcp: false,
    description: "Open orders, prescriptions waiting for review, reminders due now, unread WhatsApp messages and pending approvals, for the admin menu. Each count is included only if the user may see it.",
    input: z.object({}),
    run: (ctx) => reports.adminBadges(ctx),
  }),
  get_storage_usage: op({
    title: "Storage and daily usage", domain: "reports", write: false,
    description: "Database size against the plan's storage limit (DB_STORAGE_LIMIT_MB; on D1 the Free plan's 500 MB when unset, on PostgreSQL no percentage when unset), approximate row counts of the fast-growing tables, the automatic retention periods for operational data, and today's Worker requests and database rows read/written against the free plan's daily limits (`daily`, approximate, day in UTC).",
    input: z.object({}),
    run: async (ctx) => {
      requirePerm(ctx, "reports:read");
      const [storage, daily] = await Promise.all([housekeeping.storageUsage(ctx.db, ctx.env.DB_STORAGE_LIMIT_MB), dailyUsage(ctx.db, ctx.env.USAGE_LIMITS)]);
      return { ...storage, daily };
    },
  }),
  get_dashboard: op({
    title: "Dashboard", domain: "reports", write: false,
    description: "KPIs for the admin dashboard.",
    input: z.object(dateRange),
    run: (ctx, i) => reports.dashboard(ctx, i),
  }),
  get_sales_summary: op({
    title: "Sales summary", domain: "reports", write: false,
    description: "Gross/net sales (refunds separate), orders, AOV, new vs returning, top products/categories, open pipeline, COD outstanding, payment failures for a date range (default last 30 days).",
    input: z.object(dateRange),
    run: (ctx, i) => reports.salesSummary(ctx, i),
  }),
  get_visitor_areas: op({
    title: "Visitor areas", domain: "reports", write: false,
    description: "Storefront visits per area between two IST dates. `network`: PIN code/city guessed from the internet connection (approximate, often wrong on mobile data). `entered`: PIN codes visitors typed. With orders placed for each PIN code and whether a delivery zone covers it.",
    input: z.object({ from_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    run: (ctx, i) => visitors.visitorAreas(ctx, i),
  }),
  get_inventory_report: op({
    title: "Inventory report", domain: "reports", write: false,
    description: "Stock totals, retail value, out-of-stock/low/expired counts and warnings.",
    input: z.object({}),
    run: (ctx) => inventory.inventoryReport(ctx),
  }),
  get_customer_metrics: op({
    title: "Customer metrics", domain: "reports", write: false,
    description: "Customer counts, repeat rate, consent totals, top customers.",
    input: z.object(dateRange),
    run: (ctx, i) => reports.customerMetrics(ctx, i),
  }),
  get_message_spend: op({
    title: "WhatsApp message spend", domain: "reports", write: false,
    description: "Outbound messages by category/purpose with estimated cost (indicative rates).",
    input: z.object(dateRange),
    run: (ctx, i) => messaging.messageSpend(ctx, i),
  }),
  list_delivery_zones: op({
    title: "List delivery zones", domain: "settings", write: false,
    description: "Serviceable PIN codes, fees, free-delivery thresholds, minimum order, COD availability, windows.",
    input: z.object({}),
    run: (ctx) => delivery.listZones(ctx),
  }),
  update_delivery_zone: op({
    title: "Create/update delivery zone", domain: "settings", write: true,
    description: "Create or update a delivery zone (omit id to create).",
    input: delivery.ZoneInput,
    run: (ctx, i) => delivery.upsertZone(ctx, i),
  }),
  get_store_settings: op({
    title: "Get store settings", domain: "settings", write: false,
    description: "Non-secret store settings (profile, policies, checkout, compliance flags, messaging).",
    input: z.object({}),
    run: async (ctx) => (requirePerm(ctx, "settings:read"), settings.getSettings(ctx.db)),
  }),
  update_store_settings: op({
    title: "Update store settings (non-secret)", domain: "settings", write: true,
    description: "Patch non-secret settings by group. Sensitive groups (compliance etc.) via MCP return an approval request; pass approval_token after the owner approves.",
    input: z.object({ patch: settings.SettingsPatch, approval_token: z.string().optional() }),
    run: async (ctx, i) => {
      if (settings.isSensitivePatch(i.patch) && ctx.source === "mcp") {
        if (!i.approval_token) {
          return approvals.createApproval(ctx, { action: "settings_change", resourceType: "settings", resourceId: Object.keys(i.patch).join(","), payload: i.patch, summary: `Change settings: ${JSON.stringify(i.patch).slice(0, 300)}` });
        }
        const s = await settings.getSettings(ctx.db);
        const claim = await approvals.claimApproval(ctx, { token: i.approval_token }, "settings_change", { mcpConfirmMode: "admin_ui" });
        if (claim.alreadyExecuted) return claim.result;
        if (JSON.stringify(claim.payload) !== JSON.stringify(i.patch)) throw invalid("Patch differs from the approved request");
        const out = await settings.updateSettings(ctx, i.patch, { approved: true });
        await approvals.finishApproval(ctx, claim.row.id, true, { applied: true });
        void s;
        return out;
      }
      return settings.updateSettings(ctx, i.patch);
    },
  }),
  get_audit_log: op({
    title: "Audit log", domain: "reports", write: false,
    description: "Who did what, when, from where (admin/MCP/system), with redacted before/after.",
    input: z.object({ resource_type: z.string().optional(), resource_id: z.string().optional(), actor: z.string().optional(), action: z.string().optional(), source: z.string().optional(), ...dateRange, ...page }),
    run: (ctx, i) => reports.auditLog(ctx, i),
  }),

  // ───────────── Admin-only (never exposed to MCP) ─────────────
  list_approvals: op({
    title: "Approvals", domain: "admin", write: false, mcp: false,
    description: "Pending/decided approval requests.",
    input: z.object({ status: z.string().optional(), ...page }),
    run: (ctx, i) => approvals.listApprovals(ctx, i),
  }),
  decide_approval: op({
    title: "Approve/reject", domain: "admin", write: true, mcp: false,
    description: "Approve or reject; approving refunds/campaigns/merges executes them immediately.",
    input: z.object({ approval_id: z.number().int(), decision: z.enum(["approve", "reject"]), reason: z.string().trim().max(300).optional().nullable().describe("Why — required when rejecting") }),
    run: async (ctx, i): Promise<unknown> => {
      if (i.decision === "reject" && !i.reason) throw invalid("Give a reason for rejecting");
      const row = await approvals.decideApproval(ctx, i.approval_id, i.decision, i.reason);
      if (i.decision === "reject") return row;
      // Execute right away on approval (the approver is the human confirmation).
      switch (row.action) {
        case "refund": return payments.confirmRefund(ctx, { approval_id: row.id });
        case "campaign_send": return campaigns.confirmCampaign(ctx, { approval_id: row.id });
        case "customer_merge": return confirmMerge(ctx, { ...row.payload, approval_id: row.id });
        default: return row; // settings_change / bulk_archive: the requester re-submits with the token
      }
    },
  }),
  list_users: op({ title: "Staff users", domain: "admin", write: false, mcp: false, description: "Staff accounts and roles.", input: z.object({}), run: (ctx) => authSvc.listUsers(ctx) }),
  upsert_user: op({ title: "Add/edit staff user", domain: "admin", write: true, mcp: false, description: "Owner only.", input: authSvc.UserInput, run: (ctx, i) => authSvc.upsertUser(ctx, i) }),
  delete_user: op({ title: "Delete staff user", domain: "admin", write: true, mcp: false, description: "Owner only. Removes the account for good (not yourself, not the last owner); past actions keep their email.", input: id("user_id"), run: (ctx, i) => authSvc.deleteUser(ctx, i.user_id) }),
  list_mcp_grants: op({ title: "AI client authorizations", domain: "admin", write: false, mcp: false, description: "MCP clients authorized by staff.", input: z.object({}), run: (ctx) => authSvc.listMcpGrants(ctx) }),
  revoke_mcp_grant: op({ title: "Revoke AI client", domain: "admin", write: true, mcp: false, description: "Revoke an MCP client's access.", input: id("grant_id"), run: (ctx, i) => authSvc.revokeMcpGrant(ctx, i.grant_id) }),
} satisfies Record<string, Op<any>>;

export type OpName = keyof typeof OPS;

/**
 * Run an operation: validate input, enforce idempotency for writes, map DB errors, audit MCP calls.
 * Every permission check still happens inside the service functions.
 */
export async function runOp(ctx: Ctx, name: string, rawInput: unknown) {
  const def = (OPS as Record<string, Op<any>>)[name];
  if (!def) throw new AppError("NOT_FOUND", `Unknown operation ${name}`);
  if (ctx.source === "mcp" && def.mcp === false) throw new AppError("FORBIDDEN", `${name} is not available to AI clients`);
  const raw = (rawInput ?? {}) as Record<string, unknown>;
  const idemKey = def.write && typeof raw.idempotency_key === "string" && name !== "create_order" ? raw.idempotency_key : null;
  const { idempotency_key: _drop, ...rest } = raw;
  const parsed = def.input.safeParse(name === "create_order" ? raw : rest);
  if (!parsed.success) throw mapDbError(parsed.error); // → VALIDATION_ERROR with details.issues [{path, message}]

  let scope = "";
  let reqHash = "";
  if (idemKey) {
    scope = `${ctx.actor.type}:${ctx.actor.id}:${name}`;
    reqHash = await sha256Hex(JSON.stringify(parsed.data));
    const ins = await run(ctx.db, "INSERT INTO idempotency_keys (scope, key, request_hash, created_at) VALUES (?,?,?,?) ON CONFLICT(scope, key) DO NOTHING", scope, idemKey, reqHash, nowIso());
    if (!ins.meta.changes) {
      const prior = await first<{ request_hash: string; response: string | null }>(ctx.db, "SELECT request_hash, response FROM idempotency_keys WHERE scope = ? AND key = ?", scope, idemKey);
      if (prior?.request_hash !== reqHash) throw new AppError("IDEMPOTENCY_MISMATCH", "This idempotency key was used with different input");
      if (prior.response == null) throw new AppError("CONFLICT", "A request with this idempotency key is still in progress");
      return { ...(JSON.parse(prior.response) as object), idempotent_replay: true };
    }
  }
  try {
    const result = await def.run(ctx, parsed.data);
    if (idemKey) await run(ctx.db, "UPDATE idempotency_keys SET response = ? WHERE scope = ? AND key = ?", JSON.stringify(result ?? null), scope, idemKey);
    if (ctx.source === "mcp" && !def.write) await audit(ctx, { action: `mcp.${name}`, detail: JSON.stringify(parsed.data).slice(0, 300) });
    return result;
  } catch (e) {
    if (idemKey) await run(ctx.db, "DELETE FROM idempotency_keys WHERE scope = ? AND key = ?", scope, idemKey);
    const mapped = mapDbError(e);
    if (mapped instanceof AppError && (mapped.code === "FORBIDDEN" || ctx.source === "mcp")) {
      await audit(ctx, { action: `${ctx.source}.${name}`, outcome: mapped.code === "FORBIDDEN" ? "denied" : "error", detail: mapped.message });
    }
    throw mapped;
  }
}

export function mcpTools() {
  return Object.entries(OPS as Record<string, Op<any>>).filter(([, d]) => d.mcp !== false);
}

/**
 * Permission a caller needs for a tool to be *listed* (discovery only — every service still
 * enforces its own checks). Keeps an AI client's tool list to what role ∩ scopes allow.
 */
const DOMAIN_PERM: Record<Domain, [read: string, write: string]> = {
  catalog: ["catalog:read", "catalog:write"],
  customers: ["customers:read", "customers:write"],
  orders: ["orders:read", "orders:write"],
  discounts: ["discounts:read", "discounts:write"],
  reminders: ["reminders:read", "reminders:write"],
  whatsapp: ["messages:read", "messages:send"],
  reports: ["reports:read", "reports:read"],
  settings: ["settings:read", "settings:write"],
  admin: ["users:manage", "users:manage"],
};
const TOOL_PERM: Partial<Record<string, string>> = {
  adjust_inventory: "inventory:write",
  merge_customers: "customers:merge",
  save_segment: "segments:write",
  erase_customer: "customers:delete",
  delete_product: "catalog:delete",
  bulk_delete_products: "catalog:delete",
  record_cod_collection: "payments:write",
  preview_refund: "refunds:request",
  confirm_refund: "refunds:approve",
  list_payments: "payments:read",
  list_campaigns: "campaigns:read",
  get_campaign: "campaigns:read",
  get_campaign_report: "campaigns:read",
  draft_campaign: "campaigns:write",
  preview_campaign: "campaigns:write",
  test_campaign: "campaigns:write",
  pause_campaign: "campaigns:write",
  confirm_campaign: "campaigns:confirm",
  get_audit_log: "audit:read",
  list_delivery_zones: "delivery:read",
  update_delivery_zone: "delivery:write",
};
export function toolPermission(name: string): string {
  const d = (OPS as Record<string, Op<any>>)[name];
  return TOOL_PERM[name] ?? (d ? DOMAIN_PERM[d.domain][d.write ? 1 : 0] : "users:manage");
}
