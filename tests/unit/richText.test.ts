import { describe, expect, it } from "vitest";
import { cleanDescription, isRichText, plainToRichText, richTextToPlain, sanitizeRichText } from "../../src/shared/richText";

describe("sanitizeRichText", () => {
  it("keeps the editor's formatting", () => {
    const html =
      '<h2 style="text-align: center">Title</h2><p>A <strong>bold</strong>, <em>italic</em>, <u>under</u> and <span style="color: #a33a25">red</span> word.</p>' +
      '<ul><li><p>One</p></li></ul><ol start="3"><li><p>Two</p></li></ol>' +
      '<table style="min-width: 50px"><colgroup><col style="min-width: 25px"></colgroup><tbody><tr><th colspan="1" rowspan="1"><p>K</p></th><td colspan="1" rowspan="1"><p>V</p></td></tr></tbody></table>';
    // Styles come back normalised ("text-align:center;"), everything else unchanged.
    const norm = (h: string) => h.replace(/style="([^"]*)"/g, (_m, v: string) => `style="${v.replace(/:\s*/g, ":").replace(/;?$/, ";")}"`);
    expect(sanitizeRichText(html)).toBe(norm(html));
  });

  it("removes scripts, event handlers and javascript: links", () => {
    const out = sanitizeRichText(
      '<p onclick="alert(1)">Hi<script>alert(2)</script></p><a href="javascript:alert(3)">x</a><a href="JaVaScRiPt:alert(4)">y</a><img src="x" onerror="alert(5)"><svg onload="alert(6)"><circle/></svg><style>body{}</style>',
    );
    expect(out).not.toMatch(/alert|onclick|onerror|onload|<script|<svg|<style/i);
    expect(out).toContain("<p>Hi</p>");
  });

  it("allows only safe styles", () => {
    const out = sanitizeRichText('<p style="color: red; position: fixed; text-align: center; font-size: 90px">x</p>');
    expect(out).toBe('<p style="color:red; text-align:center;">x</p>');
    // A style with url() or expression() is dropped whole.
    const bad = sanitizeRichText('<p style="color: red; background: url(javascript:alert(1))">x</p><span style="color: expression(alert(1))">y</span>');
    expect(bad).not.toMatch(/background|expression|javascript|color/i);
  });

  it("keeps YouTube embeds and drops other frames", () => {
    const yt = '<div data-youtube-video=""><iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0" width="640" height="360" allowfullscreen="true"></iframe></div>';
    expect(sanitizeRichText(yt)).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0"');
    expect(sanitizeRichText('<iframe src="https://evil.example/embed/x"></iframe><p>ok</p>')).not.toMatch(/evil|<iframe/);
    expect(sanitizeRichText('<iframe src="javascript:alert(1)"></iframe>')).not.toMatch(/javascript|<iframe/);
  });

  it("keeps https and /media/ images only", () => {
    expect(sanitizeRichText('<img src="https://cdn.shopify.com/a.png" alt="A">')).toBe('<img src="https://cdn.shopify.com/a.png" alt="A">');
    expect(sanitizeRichText('<img src="/media/products/5/d-x.webp">')).toBe('<img src="/media/products/5/d-x.webp">');
    expect(sanitizeRichText('<img src="http://plain.example/a.png"><img src="data:image/svg+xml;base64,PHN2Zz4="><p>t</p>')).toBe("<p>t</p>");
  });

  it("gives links a safe rel and only _blank targets", () => {
    expect(sanitizeRichText('<a href="https://x.example" target="_blank" rel="opener">x</a>')).toBe('<a rel="noopener noreferrer nofollow" href="https://x.example" target="_blank">x</a>');
    expect(sanitizeRichText('<a href="/c/food" target="_top">f</a>')).toBe('<a rel="noopener noreferrer nofollow" href="/c/food" target>f</a>');
  });

  it("keeps all six heading levels, without classes", () => {
    expect(sanitizeRichText('<h1 class="x">A</h1><h2>B</h2><h3>C</h3><h4>D</h4><h5>E</h5><h6 id="y">F</h6>')).toBe("<h1>A</h1><h2>B</h2><h3>C</h3><h4>D</h4><h5>E</h5><h6>F</h6>");
    expect(sanitizeRichText('<h2 style="text-align: center">A</h2>')).toBe('<h2 style="text-align:center;">A</h2>');
  });
});

describe("cleanDescription", () => {
  it("stores plain text as it is and empty editor output as nothing", () => {
    expect(cleanDescription("  Just text  ")).toBe("Just text");
    expect(cleanDescription("<p></p>")).toBeNull();
    expect(cleanDescription("<p><br></p><p></p>")).toBeNull();
    expect(cleanDescription(null)).toBeNull();
    expect(cleanDescription('<p><img src="https://cdn.shopify.com/a.png"></p>')).toBe('<p><img src="https://cdn.shopify.com/a.png"></p>');
  });
});

describe("plain text helpers", () => {
  it("tells HTML from plain text", () => {
    expect(isRichText("<p>x</p>")).toBe(true);
    expect(isRichText("Under 5 kg: use <2 scoops")).toBe(false);
  });

  it("reads HTML as plain text", () => {
    expect(richTextToPlain("<h2>How to use</h2><ul><li>Shake</li><li>Spray</li></ul><table><tr><td>Brand</td><td>Fofos &amp; Co</td></tr></table>")).toBe(
      "How to use\n• Shake\n• Spray\n\nBrand: Fofos & Co",
    );
  });

  it("turns older plain text into editor HTML, escaped", () => {
    expect(plainToRichText("How to use:\n• Shake <well>\n• Spray\n\nKeep cool & dry.")).toBe(
      "<h3>How to use</h3><ul><li><p>Shake &lt;well&gt;</p></li><li><p>Spray</p></li></ul><p>Keep cool &amp; dry.</p>",
    );
  });
});
