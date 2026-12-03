jest.mock("../../../config/db", () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock("../bills.repository");
jest.mock("../../audit/audit.repository", () => ({ log: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../../inventory/services/inventory.sale.service");
jest.mock("../../mpesa/mpesa.repository", () => ({ billHasActiveAllocations: jest.fn() }));
jest.mock("../../auth/auth.service", () => ({ verifyPinForAction: jest.fn() }));
jest.mock("../../../websocket/socket.server", () => ({ broadcast: jest.fn() }));
jest.mock("../../collections/collections.service", () => ({ assertCanServe: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../../../utils/ownerMail", () => ({ sendToOwners: jest.fn().mockResolvedValue({ sent: true }), erpUrl: (p) => p }));

const repo = require("../bills.repository");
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
  repo.getBillOwnership.mockResolvedValue({ id: BILL, owner_id: ME, status: "open" });
  repo.createOwnerTransfer.mockResolvedValue({ id: XFER, bill_id: BILL, from_owner: ME, to_owner: AMY, status: "pending" });
  repo.getOwnerTransfer.mockResolvedValue({
    id: XFER, bill_id: BILL, from_owner: ME, to_owner: AMY, requested_by: ME, status: "pending",
  });
  repo.touchBill.mockResolvedValue(undefined);
  repo.getProfileNames.mockResolvedValue({});
  repo.decideOwnerTransfer.mockImplementation(async ({ decision }) => ({ status: decision, owner_id: AMY }));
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
