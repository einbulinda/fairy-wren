jest.mock("../settings.repository");
const repo = require("../settings.repository");
const service = require("../settings.service");

beforeEach(() => {
  jest.resetAllMocks();
  repo.getAll.mockResolvedValue({ data: [], error: null });
  repo.bulkUpsert.mockResolvedValue({ data: [], error: null });
});

describe("receipt message", () => {
  const valid = {
    receipt_message: "Merry Christmas!",
    receipt_message_from: "2026-12-24T17:00",
    receipt_message_to: "2026-12-26T05:00",
  };

  test("saves a message with its period", async () => {
    await service.updateSettings(valid);
    expect(repo.bulkUpsert).toHaveBeenCalledWith(
      Object.entries(valid).map(([key, value]) => ({ key, value })),
    );
  });

  test("the message and both times may be empty", async () => {
    await service.updateSettings({ receipt_message: "", receipt_message_from: "", receipt_message_to: "" });
    expect(repo.bulkUpsert).toHaveBeenCalled();
  });

  test.each([
    ["too long", { receipt_message: "x".repeat(201) }],
    ["a date without a time", { receipt_message_from: "2026-12-24" }],
    ["an impossible time", { receipt_message_to: "2026-12-24T25:00" }],
    ["an end before the start", { ...valid, receipt_message_to: "2026-12-24T16:00" }],
  ])("refuses %s", async (_name, change) => {
    await expect(service.updateSettings(change)).rejects.toThrow("INVALID_SETTINGS_DATA");
    expect(repo.bulkUpsert).not.toHaveBeenCalled();
  });

  test("checks a changed end against the saved start", async () => {
    repo.getAll.mockResolvedValue({ data: [{ key: "receipt_message_from", value: "2026-12-24T17:00" }], error: null });
    await expect(service.updateSettings({ receipt_message_to: "2026-12-23T17:00" })).rejects.toThrow("INVALID_SETTINGS_DATA");
  });
});
