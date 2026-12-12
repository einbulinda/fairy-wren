const express = require("express");
const request = require("supertest");

jest.mock("../mail.imap", () => ({ countUnread: jest.fn().mockResolvedValue(4) }));
jest.mock("../mail.smtp", () => ({ sendMail: jest.fn() }));
const smtp = require("../mail.smtp");
const routes = require("../mail.routes");

const as = (user) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use("/mail", routes);
  return request(app);
};

test.each([
  ["an Owner", { role: "owner", permissions: [] }, 200],
  ["a role with Manage Mail", { role: "manager", permissions: ["manage_mail"] }, 200],
  ["POS staff", { role: "waitress", permissions: ["pos_access"] }, 403],
])("%s gets %s", async (_name, user, status) => {
  const res = await as(user).get("/mail/unread-count");
  expect(res.status).toBe(status);
});

test("sending is refused without the permission", async () => {
  const res = await as({ role: "waitress", permissions: ["pos_access"] })
    .post("/mail/send")
    .send({ to: "a@b.co", subject: "x", text: "y" });
  expect(res.status).toBe(403);
  expect(smtp.sendMail).not.toHaveBeenCalled();
});
