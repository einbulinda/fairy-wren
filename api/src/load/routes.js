const express = require("express");
const router = express.Router();

const authMiddleware = require("../middleware/auth.middleware");

const authRoutes = require("../modules/auth/auth.routes");
const billRoutes = require("../modules/bills/bills.routes");
const productRoutes = require("../modules/products/products.routes");
const reportsRoutes = require("../modules/reports/reports.routes");
const expenseRoutes = require("../modules/expenses/expenses.routes");
const userRoutes = require("../modules/users/users.routes");
const categoryRoutes = require("../modules/categories/categories.routes");
const supplierRoutes = require("../modules/suppliers/suppliers.routes");
const accountsRoutes = require("../modules/accounts/accounts.routes");
const inventoryRoutes = require("../modules/inventory/inventory.routes");
const paymentRoutes = require("../modules/payments/payments.routes");
const posRoutes = require("../modules/pos/pos.routes");
const journalsRoutes = require("../modules/journals/journals.routes");
const chequesRoutes = require("../modules/cheques/cheques.routes");
const payrollRoutes = require("../modules/payroll/payroll.routes");
const settingsRoutes = require("../modules/settings/settings.routes");
const accountClassRoutes = require("../modules/account-classes/account-classes.routes");
const systemRoleRoutes = require("../modules/system-roles/system-roles.routes");
const targetsRoutes = require("../modules/targets/targets.routes");
const bankReconciliationRoutes = require("../modules/bank-reconciliation/bank-reconciliation.routes");
const eventsRoutes = require("../modules/events/events.routes");
const feedbackRoutes = require("../modules/feedback/feedback.routes");
const galleryRoutes = require("../modules/gallery/gallery.routes");
const reservationsRoutes = require("../modules/reservations/reservations.routes");
const notificationsRoutes = require("../modules/notifications/notifications.routes");
const publicRoutes = require("../modules/public/public.routes");
const auditRoutes = require("../modules/audit/audit.routes");
const customersRoutes = require("../modules/customers/customers.routes");
const mailRoutes = require("../modules/mail/mail.routes");
const exchangesRoutes = require("../modules/exchanges/exchanges.routes");
const kcbRoutes = require("../modules/integrations/kcb.routes");
const kcbStkRoutes = require("../modules/integrations/kcb.stk.routes");
const mpesaRoutes = require("../modules/mpesa/mpesa.routes");
const collectionsRoutes = require("../modules/collections/collections.routes");
const systemLogsRoutes = require("../modules/system-logs/system-logs.routes");

// Public Routes
router.use(require("./health.routes"));
router.use("/auth", authRoutes);
router.use("/public", publicRoutes);
router.use("/integrations/kcb", kcbRoutes); // bank callbacks — RSA-signed, no JWT
router.use("/kcb", kcbStkRoutes); // STK Push callbacks — secret URL token, no JWT (short path: 50-char limit)

// Protected Routes
router.use("/bills", authMiddleware, billRoutes);
router.use("/products", authMiddleware, productRoutes);
router.use("/reports", authMiddleware, reportsRoutes);
router.use("/expenses", authMiddleware, expenseRoutes);
router.use("/users", authMiddleware, userRoutes);
router.use("/categories", authMiddleware, categoryRoutes);
router.use("/suppliers", authMiddleware, supplierRoutes);
router.use("/accounts", authMiddleware, accountsRoutes);
router.use("/inventory", authMiddleware, inventoryRoutes);
router.use("/payments", authMiddleware, paymentRoutes);
router.use("/pos", authMiddleware, posRoutes);
router.use("/journals", authMiddleware, journalsRoutes);
router.use("/cheques", authMiddleware, chequesRoutes);
router.use("/payroll", authMiddleware, payrollRoutes);
router.use("/settings", authMiddleware, settingsRoutes);
router.use("/account-classes", authMiddleware, accountClassRoutes);
router.use("/system-roles", authMiddleware, systemRoleRoutes);
router.use("/targets", authMiddleware, targetsRoutes);
router.use("/bank-reconciliation", authMiddleware, bankReconciliationRoutes);
router.use("/events", authMiddleware, eventsRoutes);
router.use("/feedback", authMiddleware, feedbackRoutes);
router.use("/gallery", authMiddleware, galleryRoutes);
router.use("/reservations", authMiddleware, reservationsRoutes);
router.use("/notifications", authMiddleware, notificationsRoutes);
router.use("/audit", authMiddleware, auditRoutes);
router.use("/customers", authMiddleware, customersRoutes);
router.use("/mail", authMiddleware, mailRoutes);
router.use("/exchanges", authMiddleware, exchangesRoutes);
router.use("/mpesa", authMiddleware, mpesaRoutes);
router.use("/collections", authMiddleware, collectionsRoutes);
router.use("/system-logs", authMiddleware, systemLogsRoutes);

module.exports = router;
