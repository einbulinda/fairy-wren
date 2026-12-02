jest.mock("../../../config/db", () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock("../users.repository");
jest.mock("../../settings/settings.repository");
jest.mock("../../audit/audit.repository", () => ({ log: jest.fn().mockResolvedValue(undefined) }));
jest.mock("bcrypt", () => ({ hash: jest.fn().mockResolvedValue("hashed") }));

process.env.PIN_PEPPER = process.env.PIN_PEPPER || "test-pepper";

const repo = require("../users.repository");
const settingsRepo = require("../../settings/settings.repository");
const service = require("../users.service");
const settingsService = require("../../settings/settings.service");

const owner = { userId: "o1", role: "owner", correlationId: "c" };
const manager = { userId: "m1", role: "manager", correlationId: "c" };
const ROW = {
  id: "u1", name: "Amy", role: "waitress", active: true, email: "amy@x.co",
  credit_limit: "5000.00", pin_hash: "secret", pin_fingerprint: "fp",
};

beforeEach(() => {
  jest.clearAllMocks();
  repo.userExists.mockResolvedValue({ data: null });
  repo.create.mockResolvedValue({ data: ROW, error: null });
  repo.update.mockResolvedValue({ data: ROW, error: null });
  repo.findAll.mockResolvedValue({ data: [ROW], error: null });
  settingsRepo.getByKey.mockResolvedValue({ data: { value: "7000" } });
});

const base = { name: "Amy", pin: "4321", role: "waitress", email: " Amy@X.co " };

describe("create: email and credit limit", () => {
  it("requires an email", async () => {
    await expect(service.create({ ...base, email: "" }, owner)).rejects.toThrow("EMAIL_REQUIRED");
    await expect(service.create({ ...base, email: "not-an-email" }, owner)).rejects.toThrow("INVALID_EMAIL");
  });

  it("stores the email lower-cased and the Owner's limit", async () => {
    await service.create({ ...base, credit_limit: 8000 }, owner);
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ email: "amy@x.co", credit_limit: 8000 }));
  });

  it("uses the default limit from Settings when none is given", async () => {
    await service.create(base, manager);
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ credit_limit: 7000 }));
  });

  it("lets only an Owner set a limit", async () => {
    await expect(service.create({ ...base, credit_limit: 9000 }, manager)).rejects.toThrow("CREDIT_LIMIT_OWNER_ONLY");
  });

  it("rejects a bad limit", async () => {
    await expect(service.create({ ...base, credit_limit: -1 }, owner)).rejects.toThrow("INVALID_CREDIT_LIMIT");
    await expect(service.create({ ...base, credit_limit: "abc" }, owner)).rejects.toThrow("INVALID_CREDIT_LIMIT");
  });

  it("maps a duplicate email to its own error", async () => {
    repo.create.mockResolvedValue({ data: null, error: { code: "23505", constraint: "uq_profiles_email" } });
    await expect(service.create(base, owner)).rejects.toThrow("EMAIL_ALREADY_IN_USE");
    repo.create.mockResolvedValue({ data: null, error: { code: "23505", constraint: "profiles_pin_fingerprint_key" } });
    await expect(service.create(base, owner)).rejects.toThrow("PIN_ALREADY_IN_USE");
  });

  it("never returns PIN material", async () => {
    const created = await service.create(base, owner);
    expect(created).not.toHaveProperty("pin_hash");
    expect(created).not.toHaveProperty("pin_fingerprint");
    const [listed] = await service.list({});
    expect(listed).not.toHaveProperty("pin_hash");
  });
});

describe("update", () => {
  it("can't remove an email", async () => {
    await expect(service.update("u1", { email: "" }, owner)).rejects.toThrow("EMAIL_REQUIRED");
  });

  it("only an Owner changes a limit", async () => {
    await expect(service.update("u1", { credit_limit: 100 }, manager)).rejects.toThrow("CREDIT_LIMIT_OWNER_ONLY");
    await service.update("u1", { credit_limit: 100 }, owner);
    expect(repo.update).toHaveBeenCalledWith("u1", { credit_limit: 100 });
  });

  it("a status change needs no email", async () => {
    await service.update("u1", { active: false }, manager);
    expect(repo.update).toHaveBeenCalledWith("u1", { active: false });
  });
});

describe("collection policy settings", () => {
  beforeEach(() => {
    settingsRepo.getAll.mockResolvedValue({
      data: [
        { key: "business_day_start", value: "09:00" },
        { key: "business_day_end", value: "05:00" },
      ],
      error: null,
    });
    settingsRepo.bulkUpsert.mockResolvedValue({ data: [], error: null });
  });

  it.each([
    [{ collection_cutoff_date: "1/12/2026" }],
    [{ collection_max_days: "0" }],
    [{ collection_extension_max_days: "45" }],
    [{ business_day_start: "9am" }],
    [{ default_credit_limit: "-5" }],
    [{ business_day_start: "04:00" }], // must start after it ends (overnight)
  ])("refuses %j", async (payload) => {
    await expect(settingsService.updateSettings(payload)).rejects.toThrow("INVALID_SETTINGS_DATA");
    expect(settingsRepo.bulkUpsert).not.toHaveBeenCalled();
  });

  it("accepts sensible values", async () => {
    await settingsService.updateSettings({ collection_cutoff_date: "2026-12-01", collection_max_days: "5", business_day_start: "10:00" });
    expect(settingsRepo.bulkUpsert).toHaveBeenCalled();
  });
});
