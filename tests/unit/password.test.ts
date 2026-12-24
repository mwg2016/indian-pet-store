import { describe, expect, it } from "vitest";
import { hashPassword, PASSWORD_ITERATIONS, passwordProblem, verifyPassword } from "../../src/worker/lib/password";

describe("staff passwords", () => {
  it("hashes with a fresh salt and verifies only the right password", async () => {
    const a = await hashPassword("blue kettle morning");
    const b = await hashPassword("blue kettle morning");
    expect(a).toMatch(new RegExp(`^pbkdf2-sha256\\$${PASSWORD_ITERATIONS}\\$[\\w-]{22}\\$[\\w-]{43}$`));
    expect(a).not.toBe(b);
    expect(await verifyPassword("blue kettle morning", a)).toEqual({ ok: true, rehash: false });
    expect((await verifyPassword("blue kettle mornin", a)).ok).toBe(false);
    expect((await verifyPassword("Blue kettle morning", a)).ok).toBe(false);
  });

  it("asks for an upgrade when the hash used fewer iterations", async () => {
    const old = await hashPassword("blue kettle morning", 5000);
    expect(await verifyPassword("blue kettle morning", old)).toEqual({ ok: true, rehash: true });
    expect(await verifyPassword("wrong one here", old)).toEqual({ ok: false, rehash: false });
  });

  it("refuses missing or malformed hashes", async () => {
    for (const stored of [null, undefined, "", "plain-text", "pbkdf2-sha256$abc$x$y", "pbkdf2-sha256$999999999$x$y", "md5$1000$x$y"]) {
      expect((await verifyPassword("anything at all", stored)).ok).toBe(false);
    }
  });

  it("explains weak passwords", () => {
    expect(passwordProblem("short")).toMatch(/at least 10/);
    expect(passwordProblem("x".repeat(129))).toMatch(/at most 128/);
    expect(passwordProblem("aaaaaaaaaaaa")).toMatch(/repeat/);
    expect(passwordProblem("1234567890")).toMatch(/easy/);
    expect(passwordProblem("owner@petstore.test", "owner@petstore.test")).toMatch(/email/);
    expect(passwordProblem("blue kettle morning", "owner@petstore.test")).toBeNull();
  });
});
