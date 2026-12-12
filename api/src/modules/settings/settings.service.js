const repo = require("./settings.repository");

/* Collection checkpoint policy (see migration 20261202_002). */
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime());
// Nairobi wall-clock time, as a datetime-local input sends it
const isDateTime = (v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) && isDate(v.slice(0, 10)) && isTime(v.slice(11));
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const intBetween = (lo, hi) => (v) => /^\d+$/.test(v) && Number(v) >= lo && Number(v) <= hi;

const POLICY_CHECKS = {
  collection_cutoff_date: isDate,
  collection_max_days: intBetween(1, 30),
  collection_extension_max_days: intBetween(0, 30),
  business_day_start: isTime,
  business_day_end: isTime,
  default_credit_limit: (v) => v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0,
  collection_checkpoint_mode: (v) => ["off", "record", "enforce"].includes(v),
  // Empty: the trial (record mode) has no end date
  collection_trial_end_date: (v) => v === "" || isDate(v),
  // Special receipt footer message; empty: the POS prints its default
  receipt_message: (v) => v.length <= 200,
  receipt_message_from: (v) => v === "" || isDateTime(v),
  receipt_message_to: (v) => v === "" || isDateTime(v),
};
const POLICY_HINTS = {
  collection_cutoff_date: "Cut-off date must be a date (YYYY-MM-DD)",
  collection_max_days: "Days to settle must be a whole number from 1 to 30",
  collection_extension_max_days: "Extension days must be a whole number from 0 to 30",
  business_day_start: "Business day start must be a time (HH:MM)",
  business_day_end: "Business day end must be a time (HH:MM)",
  default_credit_limit: "Default credit limit must be KSh 0 or more",
  collection_checkpoint_mode: "Checkpoint mode must be off, record or enforce",
  collection_trial_end_date: "Trial end date must be a date (YYYY-MM-DD) or empty",
  receipt_message: "Receipt message must be 200 characters or fewer",
  receipt_message_from: "Receipt message start must be a date and time, or empty",
  receipt_message_to: "Receipt message end must be a date and time, or empty",
};

exports.getSettings = async () => {
  const { data, error } = await repo.getAll();
  if (error) throw new Error("FAILED_TO_FETCH_SETTINGS");

  // Convert array of {key, value} to a flat object
  const settings = {};
  for (const row of data) {
    settings[row.key] = row.value;
  }
  return settings;
};

exports.updateSettings = async (payload) => {
  if (!payload || typeof payload !== "object") {
    throw new Error("INVALID_SETTINGS_DATA");
  }

  const entries = Object.entries(payload).map(([key, value]) => ({
    key,
    value: String(value ?? "").trim(),
  }));

  // Collection policy values must make sense before they drive the checkpoint.
  const merged = { ...(await exports.getSettings()), ...Object.fromEntries(entries.map((e) => [e.key, e.value])) };
  for (const { key, value } of entries) {
    const check = POLICY_CHECKS[key];
    if (check && !check(value)) {
      const err = new Error("INVALID_SETTINGS_DATA");
      err.details = [POLICY_HINTS[key]];
      throw err;
    }
  }
  if (entries.some((e) => e.key === "business_day_start" || e.key === "business_day_end")) {
    // The day runs overnight: it must start after it ends (e.g. 09:00 → 05:00).
    if (!(merged.business_day_start > merged.business_day_end)) {
      const err = new Error("INVALID_SETTINGS_DATA");
      err.details = ["The business day starts after it ends, e.g. 09:00 to 05:00 the next morning"];
      throw err;
    }
  }

  if (entries.some((e) => e.key === "receipt_message_from" || e.key === "receipt_message_to")) {
    const { receipt_message_from: from, receipt_message_to: to } = merged;
    if (from && to && from >= to) {
      const err = new Error("INVALID_SETTINGS_DATA");
      err.details = ["The receipt message must end after it starts"];
      throw err;
    }
  }

  if (entries.length === 0) throw new Error("NO_FIELDS_TO_UPDATE");

  const { error } = await repo.bulkUpsert(entries);
  if (error) {
    // Keep the real database error in the logs (System Logs); the client gets the generic code.
    console.error("[Settings] Failed to save settings:", error.message);
    throw new Error("FAILED_TO_UPDATE_SETTINGS");
  }

  return exports.getSettings();
};
