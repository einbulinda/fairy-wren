const repo = require("./customers.repository");
const creditRepo = require("./customers.credit.repository");
const credit = require("./customers.credit.service");
const auditRepo = require("../audit/audit.repository");
const { respond } = require("../../utils/common");

exports.listAccounts = async (req, res, next) => {
  try {
    const [rows, { facts, bands }] = await Promise.all([repo.listAccounts(req.query), credit.summaries()]);
    const byId = new Map(facts.map((f) => [f.customer_id, f]));
    const data = rows.map((r) => {
      const c = credit._internal.buildCredit(r, byId.get(r.id), bands);
      return {
        ...r,
        credit_limit: c.customer.creditLimit,
        is_director: c.customer.isDirector,
        director_name: c.customer.directorName,
        credit_band: c.band,
        avg_days_to_pay: c.avgDaysToPay,
        written_off_amount: c.writtenOff.amount,
        // Score uses typed-name bills too, so its balance can exceed the linked one
        credit_outstanding: c.outstanding,
      };
    });
    res.set("Cache-Control", "private, max-age=15");
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.createAccount = async (req, res, next) => {
  try {
    const { name, phone, email, notes } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, message: "Name is required" });
    const customer = await repo.createAccount({ name: name.trim(), phone, email, notes });
    respond(res, 201, customer);
  } catch (err) {
    next(err);
  }
};

exports.updateAccount = async (req, res, next) => {
  try {
    const customer = await repo.updateAccount(req.params.id, req.body);
    if (!customer) return res.status(404).json({ success: false, message: "Customer not found" });
    respond(res, 200, customer);
  } catch (err) {
    next(err);
  }
};

exports.deleteAccount = async (req, res, next) => {
  try {
    await repo.deleteAccount(req.params.id);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
};

exports.getAccountBills = async (req, res, next) => {
  try {
    const data = await repo.getAccountBills(req.params.id, req.query);
    res.set("Cache-Control", "private, max-age=10");
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.listUnlinkedNames = async (req, res, next) => {
  try {
    const data = await repo.listUnlinkedNames(req.query);
    res.set("Cache-Control", "private, max-age=15");
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.linkName = async (req, res, next) => {
  try {
    const { name } = req.body;
    if (!name) return res.status(400).json({ success: false, message: "name is required" });
    const count = await repo.linkNameToAccount(req.params.id, name);
    // The name now finds this customer at the POS too
    await creditRepo.addAlias(req.params.id, name).catch(() => null);
    respond(res, 200, { linked: count });
  } catch (err) {
    next(err);
  }
};

exports.unlinkBill = async (req, res, next) => {
  try {
    await repo.unlinkBill(req.params.billId);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
};

exports.listUnlinkedBillsForName = async (req, res, next) => {
  try {
    const name = decodeURIComponent(req.query.name || "");
    if (!name) return res.status(400).json({ success: false, message: "name query param required" });
    const data = await repo.listUnlinkedBillsForName(name);
    respond(res, 200, data);
  } catch (err) {
    next(err);
  }
};

exports.linkBills = async (req, res, next) => {
  try {
    const { billIds } = req.body;
    if (!Array.isArray(billIds) || billIds.length === 0)
      return res.status(400).json({ success: false, message: "billIds array is required" });
    const count = await repo.linkBillsByIds(req.params.id, billIds);
    respond(res, 200, { linked: count });
  } catch (err) {
    next(err);
  }
};

// ── Credit ──────────────────────────────────────────────────────────────────

const isOwner = (req) => req.user?.role === "owner";

/** GET /customers/lookup?q= : POS name suggestions with score and balance */
exports.lookup = async (req, res, next) => {
  try {
    const q = String(req.query.q || "").trim();
    respond(res, 200, q ? await credit.lookup(q.slice(0, 60)) : []);
  } catch (err) {
    next(err);
  }
};

/** GET /customers/credit-check?name= : credit for a typed name (null if no single match) */
exports.creditCheck = async (req, res, next) => {
  try {
    respond(res, 200, await credit.checkName(String(req.query.name || "").slice(0, 120)));
  } catch (err) {
    next(err);
  }
};

/** GET /customers/:id/credit */
exports.getCredit = async (req, res, next) => {
  try {
    const data = await credit.getCredit(req.params.id);
    if (!data) return res.status(404).json({ success: false, message: "Customer not found" });
    respond(res, 200, { ...data, aliases: await creditRepo.listAliases(req.params.id) });
  } catch (err) {
    next(err);
  }
};

/** PATCH /customers/:id/credit { credit_limit, director_profile_id } (owners only) */
exports.updateCredit = async (req, res, next) => {
  try {
    if (!isOwner(req)) return res.status(403).json({ success: false, message: "Only an owner can set credit limits and directors" });
    const changes = {};
    if ("credit_limit" in req.body) {
      const v = req.body.credit_limit;
      if (v === null || v === "") changes.creditLimit = null;
      else {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0 || n > 10_000_000) {
          return res.status(400).json({ success: false, message: "Credit limit must be a positive amount, or empty for no limit" });
        }
        changes.creditLimit = Math.round(n * 100) / 100;
      }
    }
    if ("director_profile_id" in req.body) {
      const id = req.body.director_profile_id || null;
      if (id) {
        const staff = await creditRepo.findStaff(id);
        if (!staff || !["owner", "director"].includes(staff.role)) {
          return res.status(400).json({ success: false, message: "A director must be an owner or director user" });
        }
      }
      changes.directorProfileId = id;
    }
    let updated;
    try {
      updated = await creditRepo.updateCreditSettings(req.params.id, changes);
    } catch (e) {
      if (e.code === "23505") return res.status(409).json({ success: false, message: "That director is already linked to another customer" });
      throw e;
    }
    if (!updated) return res.status(404).json({ success: false, message: "Customer not found or nothing to change" });
    await auditRepo.log({
      entity: "customers",
      entity_id: req.params.id,
      action: "CUSTOMER_CREDIT_UPDATED",
      performed_by: req.user?.id,
      correlation_id: req.correlationId,
      metadata: req.body,
    });
    respond(res, 200, await credit.getCredit(req.params.id));
  } catch (err) {
    next(err);
  }
};

/** POST /customers/:id/aliases { alias } */
exports.addAlias = async (req, res, next) => {
  try {
    const result = await creditRepo.addAlias(req.params.id, req.body?.alias);
    if (!result) return res.status(400).json({ success: false, message: "Alias is required" });
    const typed = String(req.body.alias).trim();
    if (result.clash) {
      return res.status(409).json({ success: false, message: `"${typed}" already belongs to ${result.clash.name}` });
    }
    if (result.ownName) {
      return res.status(409).json({ success: false, message: `"${typed}" is this customer's own name; the POS already finds it` });
    }
    if (result.exists) {
      return res.status(409).json({ success: false, message: `"${typed}" is already listed for this customer` });
    }
    respond(res, 201, await creditRepo.listAliases(req.params.id));
  } catch (err) {
    next(err);
  }
};

/** DELETE /customers/:id/aliases/:aliasId */
exports.removeAlias = async (req, res, next) => {
  try {
    await creditRepo.removeAlias(req.params.id, req.params.aliasId);
    respond(res, 200, await creditRepo.listAliases(req.params.id));
  } catch (err) {
    next(err);
  }
};
