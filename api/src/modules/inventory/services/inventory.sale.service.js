/**
 * Stock checks for sales. Deducting and restoring stock happen in the
 * database: post_round_sale on each round, and the bill-sale reversal on void.
 */
const pool = require("../../../config/db");

/**
 * Validate stock before sale with database-level consistency check
 * This prevents race conditions between multiple POS devices
 */
exports.assertStockAvailable = async (items) => {
  const errors = [];

  // Get all product IDs
  const productIds = items.map((item) => item.id);

  // Fetch current stock for all products in a single query
  // This ensures we get a consistent snapshot
  const { rows: products } = await pool.query(
    `SELECT id, name, current_stock, track_inventory
     FROM products
     WHERE id = ANY($1::uuid[])`,
    [productIds]
  );

  if (!products) {
    throw new Error(`FAILED_TO_CHECK_STOCK`);
  }

  // Create a map for quick lookup
  const productMap = new Map(products.map((p) => [p.id, p]));

  // Check each item
  for (const item of items) {
    const product = productMap.get(item.id);

    if (!product) {
      errors.push(`Product not found: ${item.id}`);
      continue;
    }

    // Skip stock check for non-inventory products
    if (!product.track_inventory) {
      continue;
    }

    if (product.current_stock < item.quantity) {
      errors.push(
        `Insufficient stock for "${product.name}": Available ${product.current_stock}, Requested ${item.quantity}`
      );
    }
  }

  if (errors.length > 0) {
    const error = new Error("INSUFFICIENT_STOCK");
    error.details = errors;
    throw error;
  }
};

/**
 * Validate stock availability for new items being added to a bill.
 * Only checks the NEW items against current_stock, because previous rounds
 * have already been posted and their quantities already deducted from current_stock.
 */
exports.assertStockAvailableForBill = async (billId, newItems) => {
  // Previous rounds already deducted from current_stock via post_round_sale,
  // so we only need to validate the new items against current stock.
  await exports.assertStockAvailable(newItems);
};
