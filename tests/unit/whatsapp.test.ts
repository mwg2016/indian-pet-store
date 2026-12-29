import { afterEach, describe, expect, it, vi } from "vitest";
import { whatsapp } from "../../src/worker/services/whatsapp";

const env = { WHATSAPP_PROVIDER: "meta", ENVIRONMENT: "production", WA_PHONE_NUMBER_ID: "1", WA_ACCESS_TOKEN: "t" } as any;

describe("template messages to Meta", () => {
  afterEach(() => vi.unstubAllGlobals());
  const sent = async (...args: [string[], { otp?: boolean }?]) => {
    const post = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ messages: [{ id: "wamid.1" }] }));
    vi.stubGlobal("fetch", post);
    expect(await whatsapp(env).sendTemplate("+919876543210", "t", "en", ...args)).toEqual({ ok: true, providerMessageId: "wamid.1" });
    return JSON.parse(String(post.mock.calls[0][1].body)).template.components;
  };
  const text = (t: string) => [{ type: "text", text: t }];

  it("puts a sign-in code in the text and on the Copy code button", async () => {
    expect(await sent(["123456"], { otp: true })).toEqual([
      { type: "body", parameters: text("123456") },
      { type: "button", sub_type: "url", index: "0", parameters: text("123456") },
    ]);
  });
  it("adds no button to other templates", async () => {
    expect(await sent(["Asha"])).toEqual([{ type: "body", parameters: text("Asha") }]);
    expect(await sent([])).toEqual([]);
  });
});
