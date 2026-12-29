import { describe, expect, it } from "vitest";
import { categoryHead, headHtml, seo } from "../../src/worker/routes/seo";

describe("category pages", () => {
  const cat = { name: "Dry <food>", slug: "dry-food", description: null, parent_name: "Food", parent_slug: "food" };
  it("name the plain category address as canonical, with breadcrumbs and products", () => {
    const head = categoryHead("https://shop.test", "Paws", cat, [{ slug: "a", name: "A </script>" }]);
    const html = headHtml(head);
    expect(html).toContain('<link rel="canonical" href="https://shop.test/c/dry-food">');
    expect(html).toContain("<title>Dry &#60;food&#62; | Paws</title>");
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const ld = JSON.parse(html.match(/ld\+json">(.*)<\/script>/s)![1]);
    expect(ld["@graph"][0].itemListElement.map((x: any) => x.item)).toEqual(["https://shop.test/", "https://shop.test/c/food", "https://shop.test/c/dry-food"]);
    expect(ld["@graph"][1].mainEntity.itemListElement[0]).toMatchObject({ position: 1, url: "https://shop.test/product/a" });
  });
});

describe("product links", () => {
  it("moves an older /p/<slug> link to /product/<slug> for good, keeping the query string", async () => {
    const res = await seo.request("http://shop.test/p/gigwi-ball-red?utm_source=wa", {}, {} as any);
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/product/gigwi-ball-red?utm_source=wa");
  });
});
