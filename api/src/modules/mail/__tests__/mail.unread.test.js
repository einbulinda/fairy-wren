jest.mock("../mail.imap", () => ({ countUnread: jest.fn() }));
const imap = require("../mail.imap");
const { getUnread, clearUnread } = require("../mail.unread");

beforeEach(() => {
  jest.useFakeTimers();
  imap.countUnread.mockReset();
  clearUnread("info");
});
afterEach(() => jest.useRealTimers());

test("asks the mail server once for requests close together", async () => {
  imap.countUnread.mockResolvedValue(3);
  expect(await Promise.all([getUnread("info"), getUnread("info")])).toEqual([3, 3]);
  expect(imap.countUnread).toHaveBeenCalledTimes(1);
});

test("asks again after 30 seconds, or at once when a message changed", async () => {
  imap.countUnread.mockResolvedValueOnce(3).mockResolvedValueOnce(2).mockResolvedValueOnce(5);
  expect(await getUnread("info")).toBe(3);
  clearUnread("info");
  expect(await getUnread("info")).toBe(2);
  jest.advanceTimersByTime(30 * 1000);
  expect(await getUnread("info")).toBe(5);
});

test("does not keep a failure", async () => {
  imap.countUnread.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(1);
  await expect(getUnread("info")).rejects.toThrow("down");
  expect(await getUnread("info")).toBe(1);
});
