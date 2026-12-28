import { describe, expect, it } from "vitest";
import { seo } from "../../src/worker/routes/seo";

describe("product links", () => {
  it("moves an older /p/<slug> link to /product/<slug> for good, keeping the query string", async () => {
    const res = await seo.request("http://shop.test/p/gigwi-ball-red?utm_source=wa", {}, {} as any);
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/product/gigwi-ball-red?utm_source=wa");
  });
});
