/**
 * Customer credit profile and the warnings the POS shows when a bill is
 * opened for a customer.
 *
 * Credit score: average days the customer takes to pay (see the repository).
 *   green  <= credit_score_green_max_days (7)
 *   amber  <= credit_score_amber_max_days (30)
 *   red    beyond that
 *   new    no bills yet
 * A bill still open past the amber limit makes a green customer amber.
 *
 * Warnings (none at all for a director's profile):
 *   WRITTEN_OFF  has written-off bills: advise cash only, remind the amount
 *   RED          pays very late: advise cash only
 *   NO_CREDIT    credit limit set to zero: cash only
 *   OVER_LIMIT   owes at or above the credit limit
 *   AMBER        pays slowly: warn before a fresh order
 *   PENDING      has open bills with a balance
 * The customer's outstanding balance is always returned for display.
 */
const repo = require("./customers.credit.repository");

const num = (v) => Number(v || 0);
const kes = (v) => `KSh ${Math.round(num(v)).toLocaleString("en-KE")}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function bandOf(avgDays, scoredBills, bands, oldestOpenDays = null) {
  if (!scoredBills || avgDays == null) return "new";
  let band = avgDays <= bands.greenMaxDays ? "green" : avgDays <= bands.amberMaxDays ? "amber" : "red";
  // Many quick payments must not hide one old debt: a bill still open past
  // the amber limit makes the customer at least amber.
  if (band === "green" && oldestOpenDays != null && oldestOpenDays > bands.amberMaxDays) band = "amber";
  return band;
}

/** Pure: the profile the POS and ERP show, from the profile row and its facts. */
function buildCredit(profile, facts, bands) {
  const f = facts || {};
  const avgDays = f.avg_days == null ? null : num(f.avg_days);
  const scoredBills = num(f.scored_bills);
  const oldestOpenDays = f.oldest_open_days == null ? null : num(f.oldest_open_days);
  const band = bandOf(avgDays, scoredBills, bands, oldestOpenDays);
  const outstanding = Math.round(num(f.outstanding));
  const openBills = num(f.open_bills);
  const writtenOff = { amount: Math.round(num(f.written_off_amount)), bills: num(f.written_off_bills) };
  const creditLimit = profile.credit_limit == null ? null : num(profile.credit_limit);
  const isDirector = Boolean(profile.director_profile_id);

  const warnings = [];
  if (!isDirector) {
    if (writtenOff.bills > 0) {
      warnings.push({
        code: "WRITTEN_OFF", severity: "critical",
        title: "Has written-off bills: cash only",
        detail: `${kes(writtenOff.amount)} was written off on ${plural(writtenOff.bills, "bill")}. ` +
          "Serve on cash only and remind the customer of the written-off balance.",
      });
    }
    if (band === "red") {
      warnings.push({
        code: "RED", severity: "critical",
        title: "Pays very late: cash only advised",
        detail: `Takes ${avgDays} days on average to pay (over ${bands.amberMaxDays}).`,
      });
    }
    if (creditLimit === 0) {
      warnings.push({
        code: "NO_CREDIT", severity: "critical",
        title: "No credit allowed: cash only",
        detail: "This customer's credit limit is zero.",
      });
    } else if (creditLimit != null && outstanding >= creditLimit) {
      warnings.push({
        code: "OVER_LIMIT", severity: "critical",
        title: "Credit limit reached",
        detail: `Owes ${kes(outstanding)} against a limit of ${kes(creditLimit)}.`,
      });
    }
    if (band === "amber") {
      const slow = avgDays > bands.greenMaxDays;
      warnings.push({
        code: "AMBER", severity: "warning",
        title: "Amber credit score",
        detail: (slow
          ? `Takes ${avgDays} days on average to pay.`
          : `Has a bill unpaid for ${oldestOpenDays} days.`) +
          " Confirm before serving a fresh order on credit.",
      });
    }
    if (openBills > 0) {
      warnings.push({
        code: "PENDING", severity: "warning",
        title: `Has ${plural(openBills, "pending bill")}`,
        detail: `${kes(outstanding)} outstanding` +
          (f.oldest_open_days != null ? `, oldest ${plural(num(f.oldest_open_days), "day")} old.` : "."),
      });
    }
  }

  const cashOnly = warnings.some((w) => ["WRITTEN_OFF", "RED", "NO_CREDIT"].includes(w.code));
  return {
    customer: {
      id: profile.id,
      name: profile.name,
      phone: profile.phone || null,
      isDirector,
      directorName: profile.director_name || null,
      creditLimit,
    },
    outstanding,
    openBills,
    oldestOpenDays,
    writtenOff,
    avgDaysToPay: avgDays,
    scoredBills,
    band,
    bands,
    cashOnly,
    warnings,
  };
}

exports.getCredit = async (customerId) => {
  const profile = await repo.findProfile(customerId);
  if (!profile) return null;
  const [[facts], bands] = await Promise.all([repo.getFacts([customerId]), repo.getBandSettings()]);
  return buildCredit(profile, facts, bands);
};

/** Credit for a typed name, when it belongs to exactly one profile. */
exports.checkName = async (name) => {
  const id = await repo.resolveName(name);
  return id ? exports.getCredit(id) : null;
};

/** POS name suggestions, each with its score and balance. */
exports.lookup = async (q) => {
  const profiles = await repo.searchProfiles(q);
  if (!profiles.length) return [];
  const [facts, bands] = await Promise.all([repo.getFacts(profiles.map((p) => p.id)), repo.getBandSettings()]);
  const byId = new Map(facts.map((f) => [f.customer_id, f]));
  return profiles.map((p) => {
    const c = buildCredit(p, byId.get(p.id), bands);
    return {
      id: p.id,
      name: p.name,
      matchedAlias: p.matched_alias || null,
      isDirector: c.customer.isDirector,
      band: c.band,
      outstanding: c.outstanding,
      cashOnly: c.cashOnly,
      warningCount: c.warnings.length,
    };
  });
};

/** Score columns for the ERP customer list: { [customerId]: summary }. */
exports.summaries = async () => {
  const [facts, bands] = await Promise.all([repo.getFacts(null), repo.getBandSettings()]);
  return { facts, bands };
};

exports.resolveName = (name) => repo.resolveName(name);

exports._internal = { bandOf, buildCredit };
