/** "" / null → null; otherwise trimmed and lower-cased. */
const normEmail = (v) => {
  if (v === undefined) return undefined;
  const s = String(v ?? "").trim().toLowerCase();
  return s || null;
};

exports.CreateUserDTO = (p) => ({
  name: String(p.name).trim(),
  pin: String(p.pin),
  role: String(p.role),
  email: normEmail(p.email) ?? null,
  credit_limit: p.credit_limit,
});

exports.UpdateUserDTO = (p) => {
  const dto = {};
  if (p.name !== undefined) dto.name = String(p.name).trim();
  if (p.pin !== undefined) dto.pin = String(p.pin); // raw PIN — service will hash
  if (p.role !== undefined) dto.role = String(p.role);
  if (p.active !== undefined) dto.active = Boolean(p.active);
  if (p.email !== undefined) dto.email = normEmail(p.email);
  if (p.credit_limit !== undefined) dto.credit_limit = p.credit_limit;
  return dto;
};
