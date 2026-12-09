jest.setTimeout(1000);
process.env.PIN_PEPPER = "test-pepper";
process.env.JWT_SECRET = "test-secret";
// Unit tests mock their repositories, but importing config/db needs a URL.
// Point it at a closed port so a test that forgets a mock fails fast instead
// of touching a real database (even one set in the shell).
process.env.DATABASE_URL = "postgres://unit:unit@127.0.0.1:1/unit_tests";
