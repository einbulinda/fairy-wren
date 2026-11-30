jest.mock("../socket.server", () => ({ broadcast: jest.fn() }));
jest.mock("../../config/db", () => ({ query: jest.fn() }));

const { broadcast } = require("../socket.server");
const pool = require("../../config/db");
const { dispatchNotification } = require("../pg.subscriber")._internal;

const flush = () => new Promise((r) => setImmediate(r));
const BILL = { id: "b1", customer_name: "steve", invoice_number: "FWPD0Z", status: "open", balance_due: "3550" };
const payment = (over = {}) => ({
  id: "p1", bill_id: "b1", amount: "350.00", payment_type: "mpesa",
  status: "confirmed", is_paid: true, mpesa_code: "UAB12CD34", ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  pool.query.mockResolvedValue({ rows: [BILL] });
});

describe("payment:mpesa_applied", () => {
  it("announces a confirmed M-Pesa payment with the bill's name and balance", async () => {
    dispatchNotification({ table: "payments", event: "INSERT", new: payment() });
    await flush();
    expect(broadcast).toHaveBeenCalledWith(
      "payment:mpesa_applied",
      expect.objectContaining({
        billId: "b1", customerName: "steve", invoiceNumber: "FWPD0Z",
        amount: 350, receipt: "UAB12CD34", balanceDue: 3550, closed: false,
      }),
    );
  });

  it("says the bill is closed when the payment completed it", async () => {
    pool.query.mockResolvedValue({ rows: [{ ...BILL, status: "completed", balance_due: "0" }] });
    dispatchNotification({ table: "payments", event: "INSERT", new: payment() });
    await flush();
    expect(broadcast).toHaveBeenCalledWith("payment:mpesa_applied", expect.objectContaining({ closed: true, balanceDue: 0 }));
  });

  it.each([
    ["cash", { payment_type: "cash" }],
    ["a pending manual M-Pesa entry", { status: "pending", is_paid: false }],
  ])("stays quiet for %s", async (_, over) => {
    dispatchNotification({ table: "payments", event: "INSERT", new: payment(over) });
    await flush();
    expect(pool.query).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalledWith("payment:mpesa_applied", expect.anything());
    expect(broadcast).toHaveBeenCalledWith("payment:created", expect.anything());
  });
});
