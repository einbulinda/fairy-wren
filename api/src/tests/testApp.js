const express = require("express");
const productRoutes = require("../modules/products/products.routes");
const usersRoutes = require("../modules/users/users.routes");
const authRoutes = require("../modules/auth/auth.routes");
const billsRoutes = require("../modules/bills/bills.routes");
const categoryRoutes = require("../modules/categories/categories.routes");
const supplierRoutes = require("../modules/suppliers/suppliers.routes");
const inventoryRoutes = require("../modules/inventory/inventory.routes");
const paymentRoutes = require("../modules/payments/payments.routes");

const requestContext = require("../middleware/requestContext");
const errorHandler = require("../middleware/errorHandler");

const app = express();

app.use(requestContext);
app.use(express.json());

// Mock auth: every request is the owner (who passes every permission check).
// Route tests cover routing and responses; permissions are tested in rbac.
app.use((req, res, next) => {
  req.user = { id: "test-user", userId: "test-user", role: "owner", name: "John", permissions: [] };
  next();
});

app.use("/products", productRoutes);
app.use("/users", usersRoutes);
app.use("/auth", authRoutes);
app.use("/bills", billsRoutes);
app.use("/categories", categoryRoutes);
app.use("/suppliers", supplierRoutes);
app.use("/inventory", inventoryRoutes);
app.use("/payments", paymentRoutes);

// minimal error handler
app.use(errorHandler);

module.exports = app;
