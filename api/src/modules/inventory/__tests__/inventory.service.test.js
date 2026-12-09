jest.mock("../../../config/db", () => ({ query: jest.fn() }));

const pool = require("../../../config/db");
const service = require("../services/inventory.sale.service");

const stock = (rows) => pool.query.mockResolvedValue({ rows });

describe("Inventory sale service: assertStockAvailable", () => {
  beforeEach(() => jest.clearAllMocks());

  test("passes when every tracked product has enough", async () => {
    stock([{ id: "p1", name: "Tusker", current_stock: 5, track_inventory: true }]);
    await expect(service.assertStockAvailable([{ id: "p1", quantity: 5 }])).resolves.toBeUndefined();
    expect(pool.query.mock.calls[0][1]).toEqual([["p1"]]);
  });

  test("throws INSUFFICIENT_STOCK with details when short", async () => {
    stock([{ id: "p1", name: "Tusker", current_stock: 2, track_inventory: true }]);
    await expect(service.assertStockAvailable([{ id: "p1", quantity: 5 }])).rejects.toMatchObject({
      message: "INSUFFICIENT_STOCK",
      details: ['Insufficient stock for "Tusker": Available 2, Requested 5'],
    });
  });

  test("skips products that don't track stock", async () => {
    stock([{ id: "p1", name: "Service charge", current_stock: 0, track_inventory: false }]);
    await expect(service.assertStockAvailable([{ id: "p1", quantity: 3 }])).resolves.toBeUndefined();
  });

  test("reports unknown products", async () => {
    stock([]);
    await expect(service.assertStockAvailable([{ id: "p9", quantity: 1 }])).rejects.toMatchObject({
      details: ["Product not found: p9"],
    });
  });
});
