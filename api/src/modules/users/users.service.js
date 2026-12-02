const repo = require("./users.repository");
const { CreateUserDTO, UpdateUserDTO } = require("./users.dto");
const auditRepo = require("../audit/audit.repository");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const settingsRepo = require("../settings/settings.repository");

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MAX_CREDIT_LIMIT = 10_000_000;
const isOwnerRole = (context) => context?.role === "owner";

/** Never send PIN material back to a client. */
const safe = (row) => {
  if (!row) return row;
  const { pin_hash, pin_fingerprint, ...rest } = row; // eslint-disable-line no-unused-vars
  return rest;
};

/** Whole shillings or cents, 0 … MAX; returns a number or throws. */
function parseCreditLimit(value) {
  const n = Number(value);
  if (value === "" || value === null || !Number.isFinite(n) || n < 0 || n > MAX_CREDIT_LIMIT) {
    throw new Error("INVALID_CREDIT_LIMIT");
  }
  return Math.round(n * 100) / 100;
}

function checkEmail(email) {
  if (!email) throw new Error("EMAIL_REQUIRED");
  if (!EMAIL_RE.test(email)) throw new Error("INVALID_EMAIL");
}

/** Unique-index violations: which one? */
const conflictError = (error) => {
  if (error?.code !== "23505") return null;
  const text = `${error.constraint || ""} ${error.message || ""}`;
  if (/email/i.test(text)) return new Error("EMAIL_ALREADY_IN_USE");
  return new Error("PIN_ALREADY_IN_USE");
};

async function defaultCreditLimit() {
  const { data } = await settingsRepo.getByKey("default_credit_limit");
  const n = Number(data?.value);
  return Number.isFinite(n) && n >= 0 ? n : 5000;
}

exports.list = async (filters) => {
  const { data, error } = await repo.findAll(filters);
  if (error) throw new Error("FAILED_TO_FETCH_USERS");
  return data.map(safe);
};

exports.getById = async (id) => {
  const { data, error } = await repo.findById(id);
  if (error || !data) throw new Error("USER_NOT_FOUND");
  return safe(data);
};

exports.create = async (payload, context) => {
  // 1. Basic validation
  if (!payload.name || !payload.pin || !payload.role)
    throw new Error("INVALID_USER_DATA");

  // 2️. DTO normalization
  const dto = CreateUserDTO(payload);

  // Email: required for every user (collection notifications go to Owners).
  checkEmail(dto.email);

  // Credit limit: set by an Owner; anyone else creating a user gets the
  // default from Settings. Owners are exempt, but a value is stored anyway.
  let creditLimit;
  if (dto.credit_limit !== undefined && dto.credit_limit !== null && dto.credit_limit !== "") {
    if (!isOwnerRole(context)) throw new Error("CREDIT_LIMIT_OWNER_ONLY");
    creditLimit = parseCreditLimit(dto.credit_limit);
  } else {
    creditLimit = await defaultCreditLimit();
  }

  // 3. Compute fingerprint (deterministic)
  const fingerprint = crypto
    .createHmac("sha256", process.env.PIN_PEPPER)
    .update(dto.pin)
    .digest("hex");

  // 4. Optional pre-check (UX improvement)
  const { data: existingUser } = await repo.userExists(fingerprint);
  if (existingUser) throw new Error("PIN_ALREADY_IN_USE");

  // 5. Hash PIN (non-deterministic)
  const pinHash = await bcrypt.hash(dto.pin, 10);

  const { data, error } = await repo.create({
    name: dto.name,
    pin_hash: pinHash,
    pin_fingerprint: fingerprint,
    role: dto.role,
    email: dto.email,
    credit_limit: creditLimit,
    active: true,
  });

  // Discard plain pin
  dto.pin = undefined;

  // 6. Race-condition safe handling
  if (error) {
    throw conflictError(error) || new Error("FAILED_TO_CREATE_USER");
  }

  await auditRepo.log({
    entity: "profiles",
    entity_id: data.id,
    action: "USER_CREATED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
    metadata: { name: data.name, role: data.role, email: data.email, credit_limit: data.credit_limit },
  });

  return safe(data);
};

exports.update = async (id, payload, context) => {
  const dto = UpdateUserDTO(payload);
  if (Object.keys(dto).length === 0) throw new Error("NO_FIELDS_TO_UPDATE");

  // An email can be changed but never removed.
  if (dto.email !== undefined) checkEmail(dto.email);

  // Only an Owner sets limits.
  if (dto.credit_limit !== undefined) {
    if (!isOwnerRole(context)) throw new Error("CREDIT_LIMIT_OWNER_ONLY");
    dto.credit_limit = parseCreditLimit(dto.credit_limit);
  }

  // If a new PIN is supplied, hash it and recompute the fingerprint
  if (dto.pin) {
    const fingerprint = crypto
      .createHmac("sha256", process.env.PIN_PEPPER)
      .update(dto.pin)
      .digest("hex");

    const { data: existing } = await repo.userExists(fingerprint);
    if (existing && existing.id !== id) throw new Error("PIN_ALREADY_IN_USE");

    dto.pin_hash = await bcrypt.hash(dto.pin, 10);
    dto.pin_fingerprint = fingerprint;
    delete dto.pin; // never persist raw PIN
  }

  const { data, error } = await repo.update(id, dto);
  if (error) throw conflictError(error) || new Error("FAILED_TO_UPDATE_USER");
  if (!data) throw new Error("FAILED_TO_UPDATE_USER");

  const changed = Object.keys(dto).filter((k) => !["pin_hash", "pin_fingerprint"].includes(k));
  await auditRepo.log({
    entity: "profiles",
    entity_id: id,
    action: "USER_UPDATED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
    metadata: {
      name: data.name,
      role: data.role,
      changed,
      ...(dto.credit_limit !== undefined && { credit_limit: data.credit_limit }),
      ...(dto.email !== undefined && { email: data.email }),
    },
  });

  return safe(data);
};

exports.updateStatus = async (id, active, context) => {
  if (active === false || active === "false") {
    const user = await exports.getById(id);
    if (user.role === "owner") throw new Error("CANNOT_DEACTIVATE_OWNER");
  }
  return exports.update(id, { active }, context);
};

exports.updateRole = async (id, payload, context) =>
  exports.update(id, payload, context);

exports.archive = async (id, context) => {
  const { error } = await repo.archive(id);
  if (error) throw new Error("FAILED_TO_ARCHIVE_USER");

  await auditRepo.log({
    entity: "profiles",
    entity_id: id,
    action: "USER_ARCHIVED",
    performed_by: context.userId,
    correlation_id: context.correlationId,
  });
};
