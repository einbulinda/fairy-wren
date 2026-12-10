jest.mock("../../../config/db", () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock("../collections.repository");
jest.mock("../collections.management.repository", () => ({
  countManagedForOwner: jest.fn().mockResolvedValue({ n: 0, owed: "0" }),
}));
jest.mock("../../audit/audit.repository", () => ({ log: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../../../utils/ownerMail", () => ({ sendToOwners: jest.fn().mockResolvedValue({ sent: true }), erpUrl: (p) => p }));

const repo = require("../collections.repository");
const ownerMail = require("../../../utils/ownerMail");
const service = require("../collections.service");
const { billState, policyOf } = service._internal;

const ME = "11111111-1111-4111-8111-111111111111";
const B1 = "22222222-2222-4222-8222-222222222222";
const B2 = "33333333-3333-4333-8333-333333333333";
const waiter = { userId: ME, role: "waitress", correlationId: "c" };

const SETTINGS = {
  collection_checkpoint_mode: "enforce",
  collection_cutoff_date: "2026-12-01",
  collection_max_days: "5",
  collection_extension_max_days: "5",
  business_day_start: "09:00",
  business_day_end: "05:00",
};
const bill = (id, over = {}) => ({
  id, invoice_number: "FW" + id.slice(0, 4), customer_name: "Steve", status: "open",
  created_at: "2026-12-01T20:00:00Z", business_date: "2026-12-01", base_due: "2026-12-06",
  extended_until: null, total: "1000", amount_paid: "0", pending_amount: "0",
  balance_due: "1000", payable_amount: "1000", last_prompt: null, last_plan: null, ...over,
});

let saved;
beforeEach(() => {
  jest.clearAllMocks();
  saved = null;
  repo.getClock.mockResolvedValue({
    business_date: "2026-12-02", previous_date: "2026-12-01", now_time: "10:15", settings: SETTINGS,
  });
  repo.getUser.mockResolvedValue({ id: ME, name: "Amy", role: "waitress", credit_limit: "5000" });
  repo.getCheckpoint.mockImplementation(async () => saved);
  repo.listOwnedOpenBills.mockResolvedValue([bill(B1)]);
  repo.listBusinessDayBills.mockResolvedValue([]);
  repo.enforceLapses.mockResolvedValue([]);
  repo.getMode.mockResolvedValue("enforce");
  repo.saveCheckpoint.mockImplementation(async (cp, plans) => {
    saved = { id: "cp1", status: cp.status, has_extension: cp.hasExtension, has_lapsed: cp.hasLapsed, plans: plans.map((p) => ({ ...p, bill_id: p.billId })) };
    return "cp1";
  });
});

describe("due state", () => {
  const policy = policyOf(SETTINGS);
  it.each([
    ["due in 4 days", { base_due: "2026-12-06" }, "ok", "2026-12-06"],
    ["due today", { base_due: "2026-12-02" }, "ok", "2026-12-02"],
    ["one day overdue", { base_due: "2026-12-01" }, "overdue", "2026-12-06"],
    ["past its extension", { base_due: "2026-11-20", extended_until: "2026-12-01" }, "lapsed", "2026-12-07"],
    ["overdue past the extension window, never extended", { base_due: "2026-11-25" }, "lapsed", "2026-12-07"],
    ["overdue on the last day of the window", { base_due: "2026-11-27" }, "overdue", "2026-12-02"],
  ])("%s", (_, over, state, latest) => {
    const s = billState(bill(B1, over), "2026-12-02", policy);
    expect(s.state).toBe(state);
    expect(s.latestAllowed).toBe(latest);
  });
});

describe("getStatus", () => {
  it("exempts Owners", async () => {
    repo.getUser.mockResolvedValue({ id: ME, role: "owner", credit_limit: "0" });
    const s = await service.getStatus(waiter);
    expect(s).toMatchObject({ state: "exempt", required: false, blocking: false });
  });

  it("is quiet between 05:00 and 09:00", async () => {
    repo.getClock.mockResolvedValue({ business_date: "2026-12-01", previous_date: "2026-11-30", now_time: "06:30", settings: SETTINGS });
    expect((await service.getStatus(waiter)).state).toBe("quiet");
  });

  it("blocks only in enforce mode", async () => {
    expect(await service.getStatus(waiter)).toMatchObject({ state: "due", required: true, blocking: true });
    repo.getClock.mockResolvedValue({ business_date: "2026-12-02", previous_date: "2026-12-01", now_time: "10:15", settings: { ...SETTINGS, collection_checkpoint_mode: "record" } });
    expect(await service.getStatus(waiter)).toMatchObject({ state: "due", required: true, blocking: false });
  });

  it("approves a waiting checkpoint once payments bring the user within the limit", async () => {
    saved = { id: "cp1", status: "pending", has_extension: false, has_lapsed: false, plans: [] };
    repo.autoApprovePending.mockImplementation(async () => {
      saved = { ...saved, status: "auto_approved" };
      return true;
    });
    const s = await service.getStatus(waiter); // owes 1000, limit 5000
    expect(repo.autoApprovePending).toHaveBeenCalledWith("cp1");
    expect(s.state).toBe("done");
  });

  it("notes bills management is collecting, without counting them", async () => {
    const managementRepo = require("../collections.management.repository");
    managementRepo.countManagedForOwner.mockResolvedValueOnce({ n: 2, owed: "3500.00" });
    const s = await service.getStatus(waiter);
    expect(s.position).toMatchObject({ outstanding: 1000, billsOwed: 1, billsWithManagement: 2, owedWithManagement: 3500 });

    managementRepo.countManagedForOwner.mockRejectedValueOnce(new Error("db"));
    await expect(service.getStatus(waiter)).resolves.toMatchObject({ state: "due" });
  });
});

describe("submit", () => {
  const plan = (id, over = {}) => ({ billId: id, reason: "Regular, pays Friday", promisedDate: "2026-12-05", ...over });

  it("auto-approves plans within the limit", async () => {
    const s = await service.submit({ plans: [plan(B1)] }, waiter);
    expect(repo.saveCheckpoint.mock.calls[0][0]).toMatchObject({ status: "auto_approved", overLimit: false });
    expect(s.state).toBe("done");
  });

  it("waits for an Owner over the limit", async () => {
    repo.getUser.mockResolvedValue({ id: ME, role: "waitress", credit_limit: "500" });
    const s = await service.submit({ plans: [plan(B1)] }, waiter);
    expect(repo.saveCheckpoint.mock.calls[0][0]).toMatchObject({ status: "pending", overLimit: true });
    expect(repo.saveCheckpoint.mock.calls[0][1][0].status).toBe("pending");
    expect(s.state).toBe("waiting");
  });

  it("sends an overdue bill as an extension request", async () => {
    repo.listOwnedOpenBills.mockResolvedValue([bill(B1, { base_due: "2026-12-01" })]);
    await service.submit({ plans: [plan(B1, { promisedDate: "2026-12-06" })] }, waiter);
    const [cp, plans] = repo.saveCheckpoint.mock.calls[0];
    expect(cp).toMatchObject({ status: "pending", hasExtension: true });
    expect(plans[0]).toMatchObject({ kind: "extension", status: "pending" });
  });

  it("needs a plan for every bill owed", async () => {
    repo.listOwnedOpenBills.mockResolvedValue([bill(B1), bill(B2)]);
    await expect(service.submit({ plans: [plan(B1)] }, waiter)).rejects.toThrow("COLLECTION_PLAN_MISSING");
  });

  it.each([
    ["a date after the due date", { promisedDate: "2026-12-07" }, "COLLECTION_DATE_OUT_OF_RANGE"],
    ["a date in the past", { promisedDate: "2026-12-01" }, "COLLECTION_DATE_OUT_OF_RANGE"],
    ["no date", { promisedDate: "" }, "COLLECTION_DATE_REQUIRED"],
    ["no reason", { reason: " " }, "COLLECTION_REASON_REQUIRED"],
  ])("refuses %s", async (_, over, code) => {
    await expect(service.submit({ plans: [plan(B1, over)] }, waiter)).rejects.toThrow(code);
  });

  it("clears the day on its own when nothing is owed, so the POS opens", async () => {
    repo.listOwnedOpenBills.mockResolvedValue([bill(B1, { payable_amount: "0" })]);
    const s = await service.getStatus(waiter);
    expect(repo.saveCheckpoint.mock.calls[0][0].status).toBe("cleared");
    expect(s).toMatchObject({ state: "done", required: false, blocking: false });
  });

  it("clears a partial or rejected day once nothing is owed", async () => {
    repo.listOwnedOpenBills.mockResolvedValue([]);
    saved = { id: "cp1", status: "rejected", plans: [] };
    expect((await service.getStatus(waiter)).state).toBe("done");
  });

  it("leaves a revoked user at the checkpoint even with nothing owed", async () => {
    repo.listOwnedOpenBills.mockResolvedValue([]);
    repo.getUser.mockResolvedValue({ id: ME, name: "Amy", role: "waitress", credit_limit: "5000", credit_limit_revoked_at: "now" });
    expect((await service.getStatus(waiter)).state).toBe("revoked");
    expect(repo.saveCheckpoint).not.toHaveBeenCalled();
  });

  it("can't submit twice once done", async () => {
    saved = { id: "cp1", status: "auto_approved", plans: [] };
    await expect(service.submit({ plans: [plan(B1)] }, waiter)).rejects.toThrow("COLLECTION_ALREADY_DONE");
  });
});

describe("Owner emails", () => {
  const flush = () => new Promise((r) => setImmediate(r));
  it("emails the Owners when a plan needs them", async () => {
    repo.getUser.mockResolvedValue({ id: ME, name: "Amy", role: "waitress", credit_limit: "500" });
    await service.submit({ plans: [{ billId: B1, reason: "Regular, pays Friday", promisedDate: "2026-12-05" }] }, waiter);
    await flush();
    expect(ownerMail.sendToOwners).toHaveBeenCalledWith(
      expect.objectContaining({ subject: expect.stringContaining("Approval needed: Amy") }),
    );
  });

  it("stays quiet for an automatic approval", async () => {
    await service.submit({ plans: [{ billId: B1, reason: "Regular, pays Friday", promisedDate: "2026-12-05" }] }, waiter);
    await flush();
    expect(ownerMail.sendToOwners).not.toHaveBeenCalled();
  });
});

describe("Owner decision", () => {
  const owner = { userId: "99999999-9999-4999-8999-999999999999", role: "owner", correlationId: "c" };
  const CP = "44444444-4444-4444-8444-444444444444";
  beforeEach(() => repo.decide.mockResolvedValue({ status: "approved", extended: 1, rejected: 0 }));

  it("is for Owners only", async () => {
    await expect(service.decide(CP, { decision: "approve" }, waiter)).rejects.toThrow("FORBIDDEN");
    await expect(service.listApprovals({}, waiter)).rejects.toThrow("FORBIDDEN");
  });

  it("approves every waiting plan", async () => {
    await service.decide(CP, { decision: "approve" }, owner);
    const { decisions } = repo.decide.mock.calls[0][0];
    expect(decisions.anyPlan).toBe("approved");
  });

  it("can reject single plans, with a reason", async () => {
    await expect(service.decide(CP, { decision: "approve", plans: { p1: "reject" } }, owner)).rejects.toThrow(
      "COLLECTION_REASON_REQUIRED",
    );
    await service.decide(CP, { decision: "approve", note: "Collect Valle tonight", plans: { p1: "reject" } }, owner);
    const { decisions, note } = repo.decide.mock.calls[0][0];
    expect(decisions.p1).toBe("rejected");
    expect(decisions.p2).toBe("approved");
    expect(note).toBe("Collect Valle tonight");
  });

  it("needs a reason to reject everything", async () => {
    await expect(service.decide(CP, { decision: "reject" }, owner)).rejects.toThrow("COLLECTION_REASON_REQUIRED");
  });

  it("reports when another Owner decided first", async () => {
    repo.decide.mockResolvedValue(null);
    await expect(service.decide(CP, { decision: "approve" }, owner)).rejects.toThrow("COLLECTION_ALREADY_DECIDED");
  });
});

describe("lapses (stage 5)", () => {
  const owner = { userId: "99999999-9999-4999-8999-999999999999", role: "owner", correlationId: "c" };
  const flush = () => new Promise((r) => setImmediate(r));

  it("applies lapses for the user at the checkpoint and emails the Owners", async () => {
    repo.enforceLapses.mockResolvedValue([
      { user_id: ME, user_name: "Amy", revoked_now: true, bills: [{ invoice_number: "FW1", owed: 500, deadline: "2026-12-01" }] },
    ]);
    repo.getUser
      .mockResolvedValueOnce({ id: ME, name: "Amy", role: "waitress", credit_limit: "5000" })
      .mockResolvedValue({ id: ME, name: "Amy", role: "waitress", credit_limit: "5000", credit_limit_revoked_at: "now" });
    const s = await service.getStatus(waiter);
    await flush();
    expect(repo.enforceLapses).toHaveBeenCalledWith(ME);
    expect(s).toMatchObject({ state: "revoked", blocking: true });
    expect(ownerMail.sendToOwners).toHaveBeenCalledWith(expect.objectContaining({ subject: expect.stringContaining("Credit limit revoked: Amy") }));
  });

  it("does nothing in record mode", async () => {
    repo.getMode.mockResolvedValue("record");
    expect(await service.sweepLapses()).toEqual([]);
    expect(repo.enforceLapses).not.toHaveBeenCalled();
  });

  it("stops a revoked user from serving, in enforce mode only", async () => {
    repo.getUser.mockResolvedValue({ id: ME, name: "Amy", role: "waitress", credit_limit_revoked_at: "now" });
    await expect(service.assertCanServe([ME])).rejects.toThrow("CREDIT_LIMIT_REVOKED");
    repo.getMode.mockResolvedValue("record");
    await expect(service.assertCanServe([ME])).resolves.toBeUndefined();
  });

  it("lets only an Owner restore a limit, with a reason", async () => {
    repo.restoreLimit.mockResolvedValue({ user: { id: ME, name: "Amy", role: "waitress", credit_limit: "5000" }, uncoveredLapsed: 1 });
    await expect(service.restoreLimit(ME, { note: "paid" }, waiter)).rejects.toThrow("FORBIDDEN");
    await expect(service.restoreLimit(ME, {}, owner)).rejects.toThrow("COLLECTION_REASON_REQUIRED");
    const r = await service.restoreLimit(ME, { note: "Debt agreed through payroll" }, owner);
    expect(r.uncoveredLapsed).toBe(1);
  });

  it("moves recoveries along the right steps", async () => {
    repo.decideRecovery.mockResolvedValue({ id: "r1", status: "confirmed" });
    await service.decideRecovery("44444444-4444-4444-8444-444444444444", "confirm", {}, owner);
    expect(repo.decideRecovery).toHaveBeenCalledWith(expect.objectContaining({ from: ["proposed"], to: "confirmed" }));
    await expect(service.decideRecovery("44444444-4444-4444-8444-444444444444", "cancel", {}, owner)).rejects.toThrow("COLLECTION_REASON_REQUIRED");
    await expect(service.decideRecovery("44444444-4444-4444-8444-444444444444", "deducted", {}, owner)).rejects.toThrow("RECOVERY_PERIOD_REQUIRED");
    repo.decideRecovery.mockResolvedValue(null);
    await expect(service.decideRecovery("44444444-4444-4444-8444-444444444444", "confirm", {}, owner)).rejects.toThrow("RECOVERY_ALREADY_DECIDED");
  });
});

describe("trial period, partial saves and transfers", () => {
  const plan = (id, over = {}) => ({ billId: id, reason: "Regular, pays Friday", promisedDate: "2026-12-05", ...over });
  const clockWith = (settings, today = "2026-12-02") =>
    repo.getClock.mockResolvedValue({ business_date: today, previous_date: "2026-12-01", now_time: "10:15", settings: { ...SETTINGS, ...settings } });
  const TRIAL = { collection_checkpoint_mode: "record", collection_trial_end_date: "2026-12-10" };

  it("is a non-blocking trial up to and including its last day", async () => {
    clockWith(TRIAL, "2026-12-10");
    expect(await service.getStatus(waiter)).toMatchObject({
      mode: "record",
      blocking: false,
      trial: { active: true, endDate: "2026-12-10", daysLeft: 0 },
    });
  });

  it("enforces record mode once the trial end date has passed", async () => {
    clockWith(TRIAL, "2026-12-11");
    expect(await service.getStatus(waiter)).toMatchObject({
      mode: "enforce",
      blocking: true,
      trial: { active: false, endDate: "2026-12-10" },
    });
    expect(repo.enforceLapses).toHaveBeenCalled();
  });

  it("has no trial when enforce is set by hand", async () => {
    expect((await service.getStatus(waiter)).trial).toBeNull();
  });

  it("saves some plans during the trial and leaves the rest for later", async () => {
    clockWith(TRIAL);
    repo.listOwnedOpenBills.mockResolvedValue([bill(B1), bill(B2)]);
    const s = await service.submit({ plans: [plan(B1), plan(B2, { reason: "", promisedDate: "" })], partial: true }, waiter);
    const [cp, plans] = repo.saveCheckpoint.mock.calls[0];
    expect(cp.status).toBe("partial");
    expect(plans.map((p) => p.billId)).toEqual([B1]);
    expect(ownerMail.sendToOwners).not.toHaveBeenCalled();
    expect(s).toMatchObject({ state: "partial", required: true, blocking: false });
  });

  it("still checks what was typed in a partial save", async () => {
    clockWith(TRIAL);
    repo.listOwnedOpenBills.mockResolvedValue([bill(B1), bill(B2)]);
    await expect(
      service.submit({ plans: [plan(B1, { promisedDate: "" })], partial: true }, waiter),
    ).rejects.toThrow("COLLECTION_DATE_REQUIRED");
  });

  it("treats a complete partial save as a normal submission", async () => {
    clockWith(TRIAL);
    await service.submit({ plans: [plan(B1)], partial: true }, waiter);
    expect(repo.saveCheckpoint.mock.calls[0][0].status).toBe("auto_approved");
  });

  it("refuses a partial save after the trial", async () => {
    clockWith(TRIAL, "2026-12-11");
    repo.listOwnedOpenBills.mockResolvedValue([bill(B1), bill(B2)]);
    await expect(service.submit({ plans: [plan(B1)], partial: true }, waiter)).rejects.toThrow(
      "COLLECTION_PARTIAL_NOT_ALLOWED",
    );
  });

  it("needs no plan for a bill whose transfer is waiting", async () => {
    const transfer = { id: "t1", to_user: { id: "u2", name: "Bob" }, requested_by: { id: ME, name: "Amy" }, note: null, created_at: "x" };
    repo.listOwnedOpenBills.mockResolvedValue([bill(B1), bill(B2, { pending_transfer: transfer })]);
    const status = await service.getStatus(waiter);
    expect(status.position).toMatchObject({ billsOwed: 2, billsTransferring: 1 });
    expect(status.myBills[1].pendingTransfer).toMatchObject({ id: "t1", toUser: { name: "Bob" } });

    await service.submit({ plans: [plan(B1)] }, waiter);
    expect(repo.saveCheckpoint.mock.calls[0][1].map((p) => p.billId)).toEqual([B1]);
  });

  it("clears the day when every owed bill is being transferred", async () => {
    const transfer = { id: "t1", to_user: { id: "u2", name: "Bob" }, requested_by: { id: ME, name: "Amy" } };
    repo.listOwnedOpenBills.mockResolvedValue([bill(B1, { pending_transfer: transfer })]);
    expect((await service.getStatus(waiter)).state).toBe("done");
    expect(repo.saveCheckpoint.mock.calls[0][0].status).toBe("cleared");
  });
});
