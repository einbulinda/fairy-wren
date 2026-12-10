const billsService = require("../bills.service");
const billsRepo = require("../bills.repository");
const inventoryService = require("../../inventory/services/inventory.sale.service");
const auditRepo = require("../../audit/audit.repository");

jest.mock("../bills.repository");
jest.mock("../../inventory/services/inventory.sale.service");
jest.mock("../../audit/audit.repository");
jest.mock("../../collections/collections.service", () => ({
  assertCanServe: jest.fn().mockResolvedValue(),
}));
jest.mock("../../../websocket/socket.server", () => ({ broadcast: jest.fn() }));
jest.mock("../../mpesa/mpesa.repository", () => ({
  billHasActiveAllocations: jest.fn().mockResolvedValue(false),
}));

const mpesaRepo = require("../../mpesa/mpesa.repository");

// A bill opened just now: still voidable.
beforeEach(() => billsRepo.getBillOwnership.mockResolvedValue({ id: "bill-1", status: "open", void_expired: false }));

describe("voidBill with M-Pesa allocations", () => {
  test("is blocked until allocations are reversed", async () => {
    mpesaRepo.billHasActiveAllocations.mockResolvedValueOnce(true);

    await expect(billsService.voidBill("bill-1", { userId: "user-1" })).rejects.toThrow(
      "BILL_HAS_MPESA_ALLOCATIONS",
    );
    expect(billsRepo.reverseBillSale).not.toHaveBeenCalled();
    expect(billsRepo.updateBillStatus).not.toHaveBeenCalled();
  });
});

describe("Bills ↔ Inventory Integration", () => {
  const context = { userId: "user-1", correlationId: "corr-1" };

  beforeEach(() => {
    jest.clearAllMocks();
    billsRepo.getBillOwnership.mockResolvedValue({ id: "bill-1", owner_id: "user-1", status: "open", void_expired: false });
  });

  test("addRound → checks stock, saves the round and posts the sale", async () => {
    inventoryService.assertStockAvailableForBill.mockResolvedValue();
    billsRepo.getNextRoundNumber.mockResolvedValue(1);
    billsRepo.createRound.mockResolvedValue({ data: { id: "round-1" } });
    billsRepo.insertRoundItems.mockResolvedValue({});
    billsRepo.postRoundSale.mockResolvedValue({});

    const result = await billsService.addRound(
      "bill-1",
      { items: [{ id: "prod-1", quantity: 2, price: 100 }] },
      context,
    );

    expect(inventoryService.assertStockAvailableForBill).toHaveBeenCalledWith("bill-1", [
      { id: "prod-1", quantity: 2, price: 100 },
    ]);
    expect(billsRepo.insertRoundItems).toHaveBeenCalledWith([
      { round_id: "round-1", product_id: "prod-1", quantity: 2, price: 100 },
    ]);
    // Stock and revenue are posted in the database, per round
    expect(billsRepo.postRoundSale).toHaveBeenCalledWith("round-1");
    expect(auditRepo.log).toHaveBeenCalledWith(expect.objectContaining({ action: "ROUND_CREATED" }));
    expect(result.round.id).toBe("round-1");
  });

  test("addRound → stops before saving when stock is short", async () => {
    inventoryService.assertStockAvailableForBill.mockRejectedValue(new Error("INSUFFICIENT_STOCK"));

    await expect(
      billsService.addRound("bill-1", { items: [{ id: "p1", quantity: 10 }] }, context),
    ).rejects.toThrow("INSUFFICIENT_STOCK");

    expect(billsRepo.createRound).not.toHaveBeenCalled();
    expect(billsRepo.postRoundSale).not.toHaveBeenCalled();
  });

  test("addRound → fails when the sale cannot be posted", async () => {
    inventoryService.assertStockAvailableForBill.mockResolvedValue();
    billsRepo.getNextRoundNumber.mockResolvedValue(2);
    billsRepo.createRound.mockResolvedValue({ data: { id: "round-2" } });
    billsRepo.insertRoundItems.mockResolvedValue({});
    billsRepo.postRoundSale.mockResolvedValue({ error: new Error("db") });

    billsRepo.deleteRound.mockResolvedValue({ error: null });
    jest.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      billsService.addRound("bill-1", { items: [{ id: "p1", quantity: 1, price: 50 }] }, context),
    ).rejects.toThrow("FAILED_TO_POST_ROUND_SALE");
    // The unposted round is taken off the bill again
    expect(billsRepo.deleteRound).toHaveBeenCalledWith("round-2");
    expect(auditRepo.log).not.toHaveBeenCalled();
    console.error.mockRestore();
  });

  test("addRound → removes the round when its items cannot be saved", async () => {
    inventoryService.assertStockAvailableForBill.mockResolvedValue();
    billsRepo.getNextRoundNumber.mockResolvedValue(3);
    billsRepo.createRound.mockResolvedValue({ data: { id: "round-3" } });
    billsRepo.insertRoundItems.mockResolvedValue({ error: new Error("db") });
    billsRepo.deleteRound.mockResolvedValue({ error: null });
    jest.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      billsService.addRound("bill-1", { items: [{ id: "p1", quantity: 1, price: 50 }] }, context),
    ).rejects.toThrow("FAILED_TO_ADD_ROUND_ITEMS");
    expect(billsRepo.deleteRound).toHaveBeenCalledWith("round-3");
    expect(billsRepo.postRoundSale).not.toHaveBeenCalled();
    console.error.mockRestore();
  });

  test("voidBill → reverses the sale, voids the bill and records why", async () => {
    billsRepo.reverseBillSale.mockResolvedValue({});
    billsRepo.updateBillStatus.mockResolvedValue({});

    const result = await billsService.voidBill("bill-1", context, "Mistake");

    expect(billsRepo.reverseBillSale).toHaveBeenCalledWith("bill-1");
    expect(billsRepo.updateBillStatus).toHaveBeenCalledWith("bill-1", "void", "user-1");
    expect(auditRepo.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "BILL_VOIDED", metadata: { reason: "Mistake" } }),
    );
    expect(result).toEqual({ id: "bill-1", status: "void" });
  });

  test("voidBill → refuses bills past the void window", async () => {
    billsRepo.getBillOwnership.mockResolvedValue({ id: "bill-1", status: "open", void_expired: true });

    await expect(billsService.voidBill("bill-1", context)).rejects.toThrow("BILL_VOID_TOO_OLD");
    expect(billsRepo.reverseBillSale).not.toHaveBeenCalled();
  });
});
