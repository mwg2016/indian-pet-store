import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteGithubFile, githubConfig, putGithubFile, rawUrl } from "../../src/worker/lib/github";
import { expandPhotoLinks, isPhotoKey, PHOTO_BASE_URL, photoKey, photoRepoPath, photoUrl, shortenPhotoLinks } from "../../src/shared/photos";

const env = { GITHUB_TOKEN: "test-token-123" };
const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3]);

function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

afterEach(() => vi.unstubAllGlobals());

describe("GitHub photo storage", () => {
  it("takes the repository from code; a missing token means not configured", () => {
    expect(githubConfig(env)).toMatchObject({ owner: "mwg2016", repo: "pet-store-images", branch: "main", api: "https://api.github.com" });
    expect(githubConfig({ ...env, GITHUB_API_URL: "https://github.test/" })?.api).toBe("https://github.test");
    expect(githubConfig({ ...env, GITHUB_TOKEN: "" })).toBeNull();
  });

  it("uploads with the token, base64 content and branch, and returns the raw link", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => reply(201, { content: { sha: "abc123", path: "products/7/x.webp" } }));
    vi.stubGlobal("fetch", fetchMock);
    const f = await putGithubFile(env, "products/7/x.webp", bytes, "Add photo");
    expect(f).toEqual({ path: "products/7/x.webp", sha: "abc123", url: "https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/7/x.webp" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.github.com/repos/mwg2016/pet-store-images/contents/products/7/x.webp");
    expect(init.method).toBe("PUT");
    const h = init.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer test-token-123");
    expect(h["User-Agent"]).toBeTruthy();
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({ message: "Add photo", content: Buffer.from(bytes).toString("base64"), branch: "main" });
  });

  it("retries when another upload committed at the same moment", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(reply(409, { message: "is at x but expected y" })).mockResolvedValueOnce(reply(201, { content: { sha: "s2" } }));
    vi.stubGlobal("fetch", fetchMock);
    expect((await putGithubFile(env, "products/7/y.webp", bytes, "m")).sha).toBe("s2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps GitHub errors to clear messages without leaking the token", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(403, { message: "You have exceeded a secondary rate limit" }, { "retry-after": "60" })));
    await expect(putGithubFile(env, "products/7/z.webp", bytes, "m")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    vi.stubGlobal("fetch", vi.fn(async () => reply(401, { message: "Bad credentials" })));
    const err = await putGithubFile(env, "products/7/z.webp", bytes, "m").catch((e) => e);
    expect(err.code).toBe("NOT_CONFIGURED");
    expect(String(err.message)).not.toContain("test-token-123");
    vi.stubGlobal("fetch", vi.fn(async () => reply(403, { message: "Resource not accessible by personal access token" })));
    await expect(putGithubFile(env, "products/7/z.webp", bytes, "m")).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network down"); }));
    await expect(putGithubFile(env, "products/7/z.webp", bytes, "m")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });

  it("refuses to upload without config or with an unsafe path", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(putGithubFile({}, "products/7/a.webp", bytes, "m")).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
    await expect(putGithubFile(env, "../secrets.txt", bytes, "m")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(putGithubFile(env, "products//a.webp", bytes, "m")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes with the sha; an already-deleted file is fine", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => reply(404, { message: "Not Found" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(deleteGithubFile(env, "products/7/x.webp", "abc123", "Remove photo")).resolves.toBeUndefined();
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(String(init.body))).toEqual({ message: "Remove photo", sha: "abc123", branch: "main" });
  });

  it("encodes each branch and path segment in links", () => {
    expect(rawUrl({ owner: "o", repo: "r", branch: "release/v1" }, "products/1/a b.webp")).toBe("https://raw.githubusercontent.com/o/r/release/v1/products/1/a%20b.webp");
  });
});

describe("photo links: fixed part in code, the rest in the database", () => {
  const full = "https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/6345/my1mb7ts-ega3gt.webp";
  it("cuts the fixed part off for storing and adds it back for showing", () => {
    expect(PHOTO_BASE_URL).toBe("https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/");
    expect(photoKey(full)).toBe("6345/my1mb7ts-ega3gt.webp");
    expect(photoUrl("6345/my1mb7ts-ega3gt.webp")).toBe(full);
    expect(photoRepoPath("6345/my1mb7ts-ega3gt.webp")).toBe("products/6345/my1mb7ts-ega3gt.webp");
  });
  it("leaves other links whole", () => {
    for (const u of ["https://cdn.shopify.com/s/files/a.jpg", "/media/products/1/a.webp", "data:image/png;base64,AA", "https://raw.githubusercontent.com/other/repo/main/products/1/a.webp"]) {
      expect(photoKey(u)).toBe(u);
      expect(photoUrl(u)).toBe(u);
      expect(isPhotoKey(u)).toBe(false);
    }
    expect(photoUrl(null)).toBeNull();
    expect(photoUrl("")).toBe("");
  });
  it("does the same for <img src> in description HTML", () => {
    const sent = `<p>Hi</p><img src="${PHOTO_BASE_URL}7/d-a.webp" alt="a"><img alt='b' src='https://cdn.shopify.com/b.png'><a href="${PHOTO_BASE_URL}7/x">link</a>`;
    const stored = shortenPhotoLinks(sent);
    expect(stored).toBe(`<p>Hi</p><img src="7/d-a.webp" alt="a"><img alt='b' src='https://cdn.shopify.com/b.png'><a href="${PHOTO_BASE_URL}7/x">link</a>`);
    expect(expandPhotoLinks(stored)).toBe(sent);
    expect(expandPhotoLinks(null)).toBeNull();
    expect(shortenPhotoLinks("plain text")).toBe("plain text");
  });
});
