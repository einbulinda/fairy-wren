jest.mock("../customers.credit.repository", () => ({}));

const { bandOf, buildCredit } = require("../customers.credit.service")._internal;

const bands = { greenMaxDays: 7, amberMaxDays: 30 };
const profile = (over = {}) => ({ id: "c1", name: "Wakili", phone: null, credit_limit: null, director_profile_id: null, ...over });
const facts = (over = {}) => ({
  outstanding: 0, open_bills: 0, oldest_open_days: null,
  written_off_amount: 0, written_off_bills: 0, avg_days: 2, scored_bills: 10, ...over,
});
const codes = (c) => c.warnings.map((w) => w.code);

describe("bandOf", () => {
  it("is new without history", () => {
    expect(bandOf(null, 0, bands)).toBe("new");
  });
  it("bands by average days to pay, limits inclusive", () => {
    expect(bandOf(7, 3, bands)).toBe("green");
    expect(bandOf(7.1, 3, bands)).toBe("amber");
    expect(bandOf(30, 3, bands)).toBe("amber");
    expect(bandOf(30.5, 3, bands)).toBe("red");
  });
  it("makes a green customer amber when a bill is open past the amber limit", () => {
    expect(bandOf(3, 50, bands, 31)).toBe("amber");
    expect(bandOf(3, 50, bands, 30)).toBe("green");
    expect(bandOf(40, 50, bands, 200)).toBe("red");
  });
});

describe("buildCredit", () => {
  it("has no warnings for a prompt payer with nothing owed", () => {
    const c = buildCredit(profile(), facts(), bands);
    expect(c).toMatchObject({ band: "green", outstanding: 0, cashOnly: false, warnings: [] });
  });

  it("advises cash only and reminds the written-off balance", () => {
    const c = buildCredit(profile(), facts({ written_off_amount: "4500.00", written_off_bills: 2 }), bands);
    expect(codes(c)).toEqual(["WRITTEN_OFF"]);
    expect(c.cashOnly).toBe(true);
    expect(c.warnings[0].detail).toContain("KSh 4,500");
  });

  it("warns on amber and on pending bills, showing the balance", () => {
    const c = buildCredit(profile(), facts({ avg_days: 12, outstanding: "3200", open_bills: 2, oldest_open_days: 9 }), bands);
    expect(c.band).toBe("amber");
    expect(codes(c)).toEqual(["AMBER", "PENDING"]);
    expect(c.outstanding).toBe(3200);
    expect(c.cashOnly).toBe(false);
  });

  it("treats red as cash only", () => {
    const c = buildCredit(profile(), facts({ avg_days: 45 }), bands);
    expect(codes(c)).toEqual(["RED"]);
    expect(c.cashOnly).toBe(true);
  });

  it("flags the credit limit, and a zero limit as no credit", () => {
    expect(codes(buildCredit(profile({ credit_limit: "5000" }), facts({ outstanding: 5000, open_bills: 1, oldest_open_days: 1 }), bands)))
      .toEqual(["OVER_LIMIT", "PENDING"]);
    expect(codes(buildCredit(profile({ credit_limit: "5000" }), facts({ outstanding: 4999, open_bills: 1, oldest_open_days: 1 }), bands)))
      .toEqual(["PENDING"]);
    const zero = buildCredit(profile({ credit_limit: "0" }), facts(), bands);
    expect(codes(zero)).toEqual(["NO_CREDIT"]);
    expect(zero.cashOnly).toBe(true);
  });

  it("never warns on a director's bills, but still shows the balance", () => {
    const c = buildCredit(
      profile({ director_profile_id: "u1", director_name: "Einstein Bulinda" }),
      facts({ avg_days: 90, written_off_bills: 1, written_off_amount: 100, outstanding: 8000, open_bills: 3, oldest_open_days: 60 }),
      bands,
    );
    expect(c.warnings).toEqual([]);
    expect(c.cashOnly).toBe(false);
    expect(c.outstanding).toBe(8000);
    expect(c.customer).toMatchObject({ isDirector: true, directorName: "Einstein Bulinda" });
  });

  it("explains an amber caused by an old open bill", () => {
    const c = buildCredit(profile(), facts({ avg_days: 3, outstanding: 900, open_bills: 1, oldest_open_days: 236 }), bands);
    expect(c.band).toBe("amber");
    expect(c.warnings[0].detail).toContain("unpaid for 236 days");
  });
});
