const request = require("supertest");
const app = require("../../../tests/testApp");

jest.mock("../services/inventory.stock.service");
jest.mock("../services/inventory.receiving.service");
jest.mock("../services/inventory.stocktake.service");

const stockService = require("../services/inventory.stock.service");
const receivingService = require("../services/inventory.receiving.service");
const stockTakeService = require("../services/inventory.stocktake.service");

describe("Inventory API", () => {
  afterEach(() => jest.clearAllMocks());

  it("GET /inventory/items", async () => {
    stockService.getInventoryItems.mockResolvedValue([]);

    const res = await request(app).get("/inventory/items");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
  it("POST /stock-take-sessions", async () => {
    stockTakeService.createSession.mockResolvedValue({
      stockTakeId: "stk1",
    });

    const res = await request(app)
      .post("/inventory/stock-take-sessions")
      .send({ stockTakeName: "Weekly Count" });

    expect(res.status).toBe(201);
    expect(res.body.data.stockTakeId).toBe("stk1");
  });
});
