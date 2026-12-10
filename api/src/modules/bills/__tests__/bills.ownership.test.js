jest.mock("../../../config/db", () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock("../bills.repository");
jest.mock("../../audit/audit.repository", () => ({ log: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../../inventory/services/inventory.sale.service");
jest.mock("../../mpesa/mpesa.repository", () => ({ billHasActiveAllocations: jest.fn() }));
jest.mock("../../auth/auth.service", () => ({ verifyPinForAction: jest.fn() }));
jest.mock("../../../websocket/socket.server", () => ({ broadcast: jest.fn() }));
jest.mock("../../collections/collections.service", () => ({ assertCanServe: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../../customers/customers.credit.service", () => ({
  resolveName: jest.fn().mockResolvedValue(null),
  getCredit: jest.fn().mockResolvedValue(null),
}));
jest.mock("../../../utils/ownerMail", () => ({ sendToOwners: jest.fn().mockResolvedValue({ sent: true }), erpUrl: (p) => p }));

const repo = require("../bills.repository");
const customerCredit = require("../../customers/customers.credit.service");
const auditRepo = require("../../audit/audit.repository");
const authService = require("../../auth/auth.service");
const service = require("../bills.service");

const ME = "11111111-1111-4111-8111-111111111111";
const AMY = "22222222-2222-4222-8222-222222222222";
const BOB = "33333333-3333-4333-8333-333333333333";
const BILL = "44444444-4444-4444-8444-444444444444";
const XFER = "55555555-5555-4555-8555-555555555555";
const waiter = { userId: ME, role: "waitress", permissions: ["pos_access"], correlationId: "c" };
const owner = { userId: BOB, role: "owner", permissions: [], correlationId: "c" };

beforeEach(() => {
  jest.clearAllMocks();
  repo.createBill.mockResolvedValue({ data: { id: BILL }, error: null });
  repo.findBillOwner.mockResolvedValue({ id: AMY, name: "Amy" });
  repo.getBillOwnership.mockResolvedValue({ id: BILL, owner_id: ME, status: "open", transfer_count: 0, void_expired: false });
  repo.createOwnerTransfer.mockResolvedValue({ id: XFER, bill_id: BILL, from_owner: ME, to_owner: AMY, status: "pending" });
  repo.getOwnerTransfer.mockResolvedValue({
    id: XFER, bill_id: BILL, from_owner: ME, to_owner: AMY, requested_by: ME, status: "pending",
  });
  repo.touchBill.mockResolvedValue(undefined);
  repo.getProfileNames.mockResolvedValue({});
  repo.decideOwnerTransfer.mockImplementation(async ({ decision }) => ({ status: decision, owner_id: AMY }));
  customerCredit.resolveName.mockResolvedValue(null);
  customerCredit.getCredit.mockResolvedValue(null);
});

describe("createBill: customer profile", () => {
  const CUST = "66666666-6666-4666-8666-666666666666";
  const credit = { customer: { id: CUST }, band: "amber", outstanding: 3200, warnings: [{ code: "AMBER" }, { code: "PENDING" }] };

  it("links a typed name (or alias) to its profile and records the warnings shown", async () => {
    customerCredit.resolveName.mockResolvedValue(CUST);
    customerCredit.getCredit.mockResolvedValue(credit);

    await service.createBill({ customer_name: "eins" }, waiter);

    expect(customerCredit.resolveName).toHaveBeenCalledWith("eins");
    expect(repo.createBill).toHaveBeenCalledWith(expect.objectContaining({ customer_name: "eins", customer_id: CUST }));
    expect(auditRepo.log).toHaveBeenCalledWith(expect.objectContaining({
      action: "BILL_CREATED",
      metadata: { customer_id: CUST, credit_band: "amber", outstanding: 3200, credit_warnings: ["AMBER", "PENDING"] },
    }));
  });

  it("uses the profile picked at the POS without matching the name", async () => {
    customerCredit.getCredit.mockResolvedValue(credit);

    await service.createBill({ customer_name: "Mr W", customer_id: CUST }, waiter);

    expect(customerCredit.resolveName).not.toHaveBeenCalled();
    expect(repo.createBill).toHaveBeenCalledWith(expect.objectContaining({ customer_id: CUST }));
  });

  it("opens an unknown name without a profile", async () => {
    await service.createBill({ customer_name: "Walk-in" }, waiter);
    expect(repo.createBill.mock.calls[0][0]).not.toHaveProperty("customer_id");
  });

  it("refuses a picked profile that no longer exists", async () => {
    await expect(service.createBill({ customer_name: "X", customer_id: CUST }, waiter)).rejects.toThrow("CUSTOMER_NOT_FOUND");
    expect(repo.createBill).not.toHaveBeenCalled();
  });

  it("keeps the picked profile when the credit lookup fails", async () => {
    customerCredit.getCredit.mockRejectedValue(new Error("db down"));
    jest.spyOn(console, "error").mockImplementation(() => {});
    await service.createBill({ customer_name: "X", customer_id: CUST }, waiter);
    expect(repo.createBill).toHaveBeenCalledWith(expect.objectContaining({ customer_id: CUST }));
    console.error.mockRestore();
  });

  it("still opens the bill when the credit lookup fails", async () => {
    customerCredit.resolveName.mockRejectedValue(new Error("db down"));
    jest.spyOn(console, "error").mockImplementation(() => {});
    await service.createBill({ customer_name: "Steve" }, waiter);
    expect(repo.createBill).toHaveBeenCalled();
    console.error.mockRestore();
  });
});

describe("createBill: owner", () => {
  it("defaults the owner to the person entering the bill", async () => {
    await service.createBill({ customer_name: "Steve" }, waiter);
    expect(repo.createBill).toHaveBeenCalledWith(expect.objectContaining({ created_by: ME, owner_id: ME }));
    expect(repo.findBillOwner).not.toHaveBeenCalled();
  });

  it("opens a bill for another waiter", async () => {
    await service.createBill({ customer_name: "Steve", owner_id: AMY }, waiter);
    expect(repo.createBill).toHaveBeenCalledWith(expect.objectContaining({ created_by: ME, owner_id: AMY }));
  });

  it("refuses to open a bill in an Owner's name", async () => {
    repo.findBillOwner.mockResolvedValue({ id: AMY, name: "Amy", role: "owner" });
    await expect(service.createBill({ owner_id: AMY }, waiter)).rejects.toThrow("BILL_OWNER_IS_OWNER");
    expect(repo.createBill).not.toHaveBeenCalled();
  });

  it("refuses an owner who is not an active POS user", async () => {
    repo.findBillOwner.mockResolvedValue(null);
    await expect(service.createBill({ owner_id: AMY }, waiter)).rejects.toThrow("BILL_OWNER_INVALID");
    expect(repo.createBill).not.toHaveBeenCalled();
  });
});

describe("requestOwnerTransfer", () => {
  it("leaves a request pending without a PIN", async () => {
    const r = await service.requestOwnerTransfer(BILL, { toUserId: AMY }, waiter);
    expect(r.status).toBe("pending");
    expect(repo.decideOwnerTransfer).not.toHaveBeenCalled();
  });

  it("completes at once with the new owner's PIN", async () => {
    authService.verifyPinForAction.mockResolvedValue({ id: AMY });
    const r = await service.requestOwnerTransfer(BILL, { toUserId: AMY, pin: "1234" }, waiter);
    expect(r.status).toBe("accepted");
    expect(repo.decideOwnerTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ transferId: XFER, decision: "accepted", decidedBy: AMY }),
    );
  });

  it("refuses someone else's PIN and creates nothing", async () => {
    authService.verifyPinForAction.mockResolvedValue({ id: BOB });
    await expect(service.requestOwnerTransfer(BILL, { toUserId: AMY, pin: "9999" }, waiter)).rejects.toThrow(
      "BILL_TRANSFER_WRONG_PIN",
    );
    expect(repo.createOwnerTransfer).not.toHaveBeenCalled();
  });

  it.each([
    ["the same owner", { toUserId: ME }, "BILL_TRANSFER_SAME_OWNER"],
    ["no target", {}, "BILL_OWNER_INVALID"],
  ])("refuses %s", async (_, payload, code) => {
    await expect(service.requestOwnerTransfer(BILL, payload, waiter)).rejects.toThrow(code);
  });

  it("refuses a closed bill", async () => {
    repo.getBillOwnership.mockResolvedValue({ id: BILL, owner_id: ME, status: "completed" });
    await expect(service.requestOwnerTransfer(BILL, { toUserId: AMY }, waiter)).rejects.toThrow(
      "BILL_TRANSFER_BILL_CLOSED",
    );
  });
});

describe("accept / approve / reject / cancel", () => {
  it("accepts only with the new owner's PIN", async () => {
    authService.verifyPinForAction.mockResolvedValue({ id: AMY });
    await service.acceptOwnerTransfer(XFER, { pin: "1234" }, waiter);
    expect(repo.decideOwnerTransfer).toHaveBeenCalledWith(expect.objectContaining({ decision: "accepted", decidedBy: AMY }));

    authService.verifyPinForAction.mockResolvedValue({ id: ME });
    await expect(service.acceptOwnerTransfer(XFER, { pin: "0000" }, waiter)).rejects.toThrow("BILL_TRANSFER_WRONG_PIN");
  });

  it("lets only an Owner approve, and needs a reason to reject", async () => {
    await expect(service.decideOwnerTransferAsOwner(XFER, true, {}, waiter)).rejects.toThrow("FORBIDDEN");
    await service.decideOwnerTransferAsOwner(XFER, true, {}, owner);
    expect(repo.decideOwnerTransfer).toHaveBeenCalledWith(expect.objectContaining({ decision: "approved", decidedBy: BOB }));
    await expect(service.decideOwnerTransferAsOwner(XFER, false, {}, owner)).rejects.toThrow(
      "BILL_TRANSFER_REASON_REQUIRED",
    );
  });

  it("maps 'already decided' from the database", async () => {
    repo.decideOwnerTransfer.mockRejectedValue(Object.assign(new Error("BILL_TRANSFER_NOT_PENDING"), { detail: "approved" }));
    await expect(service.decideOwnerTransferAsOwner(XFER, true, {}, owner)).rejects.toThrow("BILL_TRANSFER_NOT_PENDING");
  });

  it("lets the people involved or an Owner cancel, nobody else", async () => {
    await service.cancelOwnerTransfer(XFER, waiter);
    const stranger = { ...waiter, userId: "66666666-6666-4666-8666-666666666666" };
    await expect(service.cancelOwnerTransfer(XFER, stranger)).rejects.toThrow("FORBIDDEN");
    await service.cancelOwnerTransfer(XFER, owner);
  });
});

describe("transfer limit (3 per bill)", () => {
  it("refuses a 4th transfer request and creates nothing", async () => {
    repo.getBillOwnership.mockResolvedValue({ id: BILL, owner_id: ME, status: "open", transfer_count: 3 });
    await expect(service.requestOwnerTransfer(BILL, { toUserId: AMY }, waiter)).rejects.toThrow("BILL_TRANSFER_LIMIT");
    expect(repo.createOwnerTransfer).not.toHaveBeenCalled();
  });

  it("allows the 3rd transfer", async () => {
    repo.getBillOwnership.mockResolvedValue({ id: BILL, owner_id: ME, status: "open", transfer_count: 2 });
    await expect(service.requestOwnerTransfer(BILL, { toUserId: AMY }, waiter)).resolves.toMatchObject({ status: "pending" });
  });

  it("refuses to approve a pending transfer once the bill has used all 3", async () => {
    repo.getBillOwnership.mockResolvedValue({ id: BILL, owner_id: ME, status: "open", transfer_count: 3 });
    await expect(service.decideOwnerTransferAsOwner(XFER, true, {}, owner)).rejects.toThrow("BILL_TRANSFER_LIMIT");
    expect(repo.decideOwnerTransfer).not.toHaveBeenCalled();
  });

  it("still lets a pending transfer be rejected or cancelled at the limit", async () => {
    repo.getBillOwnership.mockResolvedValue({ id: BILL, owner_id: ME, status: "open", transfer_count: 3 });
    await service.cancelOwnerTransfer(XFER, waiter);
    expect(repo.decideOwnerTransfer).toHaveBeenCalledWith(expect.objectContaining({ decision: "cancelled" }));
  });
});

describe("void window (24 hours)", () => {
  it("refuses to void a bill more than 24 hours old, before touching stock or accounts", async () => {
    repo.getBillOwnership.mockResolvedValue({ id: BILL, status: "open", void_expired: true });
    await expect(service.voidBill(BILL, waiter, "mistake")).rejects.toThrow("BILL_VOID_TOO_OLD");
    expect(repo.reverseBillSale).not.toHaveBeenCalled();
    expect(repo.updateBillStatus).not.toHaveBeenCalled();
  });

  it("refuses the same through a status change to void", async () => {
    repo.getBillOwnership.mockResolvedValue({ id: BILL, status: "open", void_expired: true });
    await expect(service.updateStatus(BILL, { status: "void" }, waiter)).rejects.toThrow("BILL_VOID_TOO_OLD");
    expect(repo.updateBillStatus).not.toHaveBeenCalled();
  });

  it("refuses an unknown bill", async () => {
    repo.getBillOwnership.mockResolvedValue(null);
    await expect(service.voidBill(BILL, waiter)).rejects.toThrow("BILL_NOT_FOUND");
  });
});
