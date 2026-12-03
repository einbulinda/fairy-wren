const cron = require("node-cron");
const service = require("./collections.service");
const logger = require("../../utils/logger");

let task = null;

/** Every 10 minutes: act on collection lapses (enforce mode only; see stage 5). */
exports.start = () => {
  task = cron.schedule("*/10 * * * *", async () => {
    try {
      const changes = await service.sweepLapses();
      if (changes.length) logger.info("[Collections] Lapses enforced", { users: changes.length });
    } catch (err) {
      logger.error("[Collections] Lapse sweep failed", { error: err.message });
    }
  });
};

exports.stop = () => {
  if (task) {
    task.stop();
    task = null;
  }
};
