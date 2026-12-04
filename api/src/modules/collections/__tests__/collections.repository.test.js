jest.mock("../../../config/db", () => ({ query: jest.fn(), connect: jest.fn() }));

const pool = require("../../../config/db");
const repo = require("../collections.repository");

describe("getMode (scheduled lapse sweep, credit-limit checks)", () => {
  const settings = (mode, trialEnd, today) =>
    pool.query.mockResolvedValueOnce({ rows: [{ mode, trial_end: trialEnd, today }] });

  it.each([
    ["record during the trial", "record", "2026-12-10", "2026-12-10", "record"],
    ["record after the trial ends", "record", "2026-12-10", "2026-12-11", "enforce"],
    ["record with no trial end date", "record", "", "2026-12-11", "record"],
    ["record with a malformed trial end date", "record", "10/12/2026", "2026-12-11", "record"],
    ["enforce set by hand", "enforce", "2026-12-31", "2026-12-11", "enforce"],
    ["off, whatever the trial", "off", "2026-12-01", "2026-12-11", "off"],
    ["no mode setting", null, null, "2026-12-11", "record"],
  ])("%s", async (_, mode, trialEnd, today, expected) => {
    settings(mode, trialEnd, today);
    await expect(repo.getMode()).resolves.toBe(expected);
  });
});
