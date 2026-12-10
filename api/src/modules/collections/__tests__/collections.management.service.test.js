jest.mock("../../../config/db", () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock("../collections.management.repository");
jest.mock("../collections.repository");
jest.mock("../../audit/audit.repository", () => ({ log: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../../mpesa/stk.service", () => ({
  _internal: {
    findSavedPhone: jest.fn(),
    normalizeStkPhone: jest.requireActual("../../mpesa/stk.service")._internal.normalizeStkPhone,
  },
}));

const repo = require("../collections.management.repository");
const collectionsRepo = require("../collections.repository");
const auditRepo = require("../../audit/audit.repository");
const stk = require("../../mpesa/stk.service");
const service = require("../collections.management.service");

const OWNER = "11111111-1111-4111-8111-111111111111";
const MANAGER = "22222222-2222-4222-8222-222222222222";
const WAITER = "33333333-3333-4333-8333-333333333333";
const BILL = "44444444-4444-4444-8444-444444444444";
const CUST = "55555555-5555-4555-8555-555555555555";

const owner = { userId: OWNER, role: "owner", permissions: [], correlationId: "c" };
const manager = { userId: MANAGER, role: "manager", permissions: ["manage_collections"], correlationId: "c" };
const waiter = { userId: WAITER, role: "waitress", permissions: [], correlationId: "c" };

const bill = (over = {}) => ({
  id: BILL, invoice_number: "FWAB12", customer_name: "Steve", customer_id: CUST, status: "open",
  created_at: "2026-12-01T20:00:00Z", business_date: "2026-12-01", base_due: "2026-12-06", extended_until: null,
  total: "1500", amount_paid: "500", pending_amount: "0", balance_due: "1000", payable_amount: "1000",
  owner_id: WAITER, owner_name: "Amy", owner_role: "waitress", owner_active: true,
  last_plan: null, assignment: null, ...over,
});
const assignment = (over = {}) => ({
  id: "a1", responsible_profile_id: MANAGER, responsible_name: "Meshack", customer_contact: "0712 345 678",
  remarks: "Pays on Friday", due_date: "2026-12-12", created_at: "2026-12-10T08:00:00Z",
  created_by: { id: OWNER, name: "Einstein" }, updated_at: null, updated_by: null, ...over,
});
const body = (over = {}) => ({
  responsibleProfileId: MANAGER, customerContact: "0712 345 678", remarks: "Pays on Friday", dueDate: "2026-12-12", ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  collectionsRepo.getClock.mockResolvedValue({
    business_date: "2026-12-10", previous_date: "2026-12-09", now_time: "10:00",
    settings: { collection_max_days: "5", collection_extension_max_days: "5" },
  });
  repo.getBill.mockResolvedValue(bill());
  repo.listOwedBills.mockResolvedValue([]);
  repo.listStaff.mockResolvedValue([{ id: MANAGER, name: "Meshack", role: "manager" }]);
  repo.getProfile.mockResolvedValue({ id: MANAGER, name: "Meshack", active: true });
  repo.saveAssignment.mockResolvedValue({ id: "a1", created: true });
  repo.releaseAssignment.mockResolvedValue("a1");
  repo.fillCustomerPhone.mockResolvedValue(true);
});

describe("who may use it", () => {
  it("allows Owners and manage_collections, refuses everyone else", async () => {
    await expect(service.list(owner)).resolves.toBeDefined();
    await expect(service.list(manager)).resolves.toBeDefined();
    await expect(service.list(waiter)).rejects.toThrow("FORBIDDEN");
    await expect(service.assign(BILL, body(), waiter)).rejects.toThrow("FORBIDDEN");
  });

  it("refuses a manager taking over their own bill; an Owner may", async () => {
    repo.getBill.mockResolvedValue(bill({ owner_id: MANAGER }));
    await expect(service.assign(BILL, body(), manager)).rejects.toThrow("COLLECTION_OWN_BILL");
    await expect(service.release(BILL, {}, manager)).rejects.toThrow("COLLECTION_OWN_BILL");

    repo.getBill.mockResolvedValue(bill({ owner_id: OWNER }));
    await expect(service.assign(BILL, body(), owner)).resolves.toBeDefined();
  });
});

describe("list", () => {
  it("splits owed bills into needs details, with management and past due", async () => {
    repo.listOwedBills.mockResolvedValue([
      bill(),
      bill({ id: "b2", payable_amount: "2000", assignment: assignment() }),
      bill({ id: "b3", payable_amount: "300", assignment: assignment({ due_date: "2026-12-08" }) }),
    ]);
    const out = await service.list(owner);
    expect(out.totals).toEqual({
      needsDetails: { count: 1, owed: 1000 },
      withManagement: { count: 2, owed: 2300 },
      pastDue: { count: 1, owed: 300 },
    });
    expect(out.bills[0]).toMatchObject({ outstanding: 1000, ageDays: 9, staffDue: { dueDate: "2026-12-06", state: "overdue" } });
    expect(out.bills[2].assignment).toMatchObject({ daysLeft: -2, overdue: true, responsible: { name: "Meshack" } });
    expect(out.staff).toEqual([{ id: MANAGER, name: "Meshack", role: "manager" }]);
  });

  it("gives Owners' own bills no staff due date", async () => {
    repo.listOwedBills.mockResolvedValue([bill({ owner_role: "owner", owner_id: OWNER })]);
    expect((await service.list(owner)).bills[0].staffDue).toBeNull();
  });
});

describe("assign", () => {
  it("records a staff member as responsible and audits it", async () => {
    await service.assign(BILL, body(), owner);
    expect(repo.saveAssignment).toHaveBeenCalledWith({
      billId: BILL, responsibleProfileId: MANAGER, responsibleName: "Meshack", customerContact: "0712 345 678",
      remarks: "Pays on Friday", dueDate: "2026-12-12", by: OWNER,
    });
    expect(auditRepo.log).toHaveBeenCalledWith(expect.objectContaining({ action: "COLLECTION_ASSIGNED" }));
  });

  it("accepts someone outside the staff by name, and no contact", async () => {
    await service.assign(BILL, body({ responsibleProfileId: null, responsibleName: " Lawyer Otieno ", customerContact: "" }), owner);
    expect(repo.saveAssignment).toHaveBeenCalledWith(
      expect.objectContaining({ responsibleProfileId: null, responsibleName: "Lawyer Otieno", customerContact: null }),
    );
    expect(repo.fillCustomerPhone).not.toHaveBeenCalled();
  });

  it("keeps a Safaricom contact on a customer profile that has no phone", async () => {
    await service.assign(BILL, body({ customerContact: "+254 712 345 678" }), owner);
    expect(repo.fillCustomerPhone).toHaveBeenCalledWith(CUST, "0712345678");
  });

  it("audits an edit as an update", async () => {
    repo.saveAssignment.mockResolvedValue({ id: "a1", created: false });
    await service.assign(BILL, body(), owner);
    expect(auditRepo.log).toHaveBeenCalledWith(expect.objectContaining({ action: "COLLECTION_ASSIGNMENT_UPDATED" }));
  });

  it.each([
    [{ responsibleProfileId: null, responsibleName: "" }, "COLLECTION_RESPONSIBLE_REQUIRED"],
    [{ responsibleProfileId: "nope" }, "COLLECTION_RESPONSIBLE_REQUIRED"],
    [{ remarks: " ok" }, "COLLECTION_REMARKS_REQUIRED"],
    [{ dueDate: "" }, "COLLECTION_DATE_REQUIRED"],
    [{ dueDate: "2026-12-09" }, "COLLECTION_DATE_OUT_OF_RANGE"],
    [{ dueDate: "2027-12-11" }, "COLLECTION_DATE_OUT_OF_RANGE"],
  ])("validates %p", async (over, code) => {
    await expect(service.assign(BILL, body(over), owner)).rejects.toThrow(code);
    expect(repo.saveAssignment).not.toHaveBeenCalled();
  });

  it("refuses an inactive staff member, a paid bill and a missing bill", async () => {
    repo.getProfile.mockResolvedValueOnce({ id: MANAGER, name: "Meshack", active: false });
    await expect(service.assign(BILL, body(), owner)).rejects.toThrow("COLLECTION_RESPONSIBLE_REQUIRED");

    repo.getBill.mockResolvedValueOnce(bill({ status: "completed", payable_amount: "0" }));
    await expect(service.assign(BILL, body(), owner)).rejects.toThrow("COLLECTION_BILL_NOT_OWED");

    repo.getBill.mockResolvedValueOnce(null);
    await expect(service.assign(BILL, body(), owner)).rejects.toThrow("BILL_NOT_FOUND");
  });
});

describe("release and contact", () => {
  it("hands the bill back and audits it", async () => {
    await service.release(BILL, { note: "Staff will follow up" }, owner);
    expect(repo.releaseAssignment).toHaveBeenCalledWith({ billId: BILL, by: OWNER, note: "Staff will follow up" });
    expect(auditRepo.log).toHaveBeenCalledWith(expect.objectContaining({ action: "COLLECTION_ASSIGNMENT_RELEASED" }));
  });

  it("refuses when management is not handling the bill", async () => {
    repo.releaseAssignment.mockResolvedValue(null);
    await expect(service.release(BILL, {}, owner)).rejects.toThrow("COLLECTION_ASSIGNMENT_NOT_FOUND");
  });

  it("suggests the customer's last paid M-Pesa number", async () => {
    stk._internal.findSavedPhone.mockResolvedValue({ phone: "254712345678", source: "stk" });
    await expect(service.suggestContact(BILL, manager)).resolves.toEqual({ contact: "0712 345 678", source: "stk" });
    stk._internal.findSavedPhone.mockResolvedValue(null);
    await expect(service.suggestContact(BILL, manager)).resolves.toEqual({ contact: null });
  });
});
