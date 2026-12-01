import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

delete process.env.ANTHROPIC_API_KEY; // tests use keyword replies only
process.env.OWNER_NOTIFY_NUMBER = "923001111111";

const { loadCatalog } = await import("../src/catalog.js");
const { ruleReply } = await import("../src/rules.js");
const { buildSystemPrompt } = await import("../src/prompt.js");
const { validSignature, extractMessages } = await import("../src/whatsapp.js");
const { handleMessage } = await import("../src/agent.js");

const catalog = loadCatalog();

test("loads products and contact details from the website files", () => {
  assert.ok(catalog.products.length >= 1);
  assert.equal(catalog.store.name, "SK GRIP PRO");
  assert.ok(catalog.store.siteUrl.startsWith("https://"));
});

test("system prompt lists every product", () => {
  const prompt = buildSystemPrompt(catalog);
  for (const p of catalog.products) assert.ok(prompt.includes(p.name));
});

test("keyword replies", () => {
  assert.match(ruleReply("Assalam o alaikum", catalog).text, /Welcome/);
  assert.match(ruleReply("stand ki price kya hai", catalog).text, /Magnetic Phone Stand/);
  assert.match(ruleReply("price?", catalog).text, /to be confirmed|not final/);
  assert.match(ruleReply("how long is delivery", catalog).text, /Shipping/);
  assert.equal(ruleReply("I want to talk to a human", catalog).handoff, true);
});

test("webhook signature check", () => {
  const body = Buffer.from('{"a":1}');
  const sig = "sha256=" + crypto.createHmac("sha256", "secret").update(body).digest("hex");
  assert.equal(validSignature(body, sig, "secret"), true);
  assert.equal(validSignature(body, sig, "other"), false);
  assert.equal(validSignature(body, undefined, "secret"), false);
});

test("extracts text messages from a webhook payload", () => {
  const payload = { entry: [{ changes: [{ value: {
    contacts: [{ wa_id: "923000000000", profile: { name: "Ali" } }],
    messages: [{ id: "wamid.1", from: "923000000000", type: "text", text: { body: "hi" } }],
  } }] }] };
  assert.deepEqual(extractMessages(payload), [{ id: "wamid.1", from: "923000000000", name: "Ali", type: "text", text: "hi" }]);
});

test("human handoff pauses the bot and owner can turn it back on", async () => {
  const from = "923009999999";
  const first = await handleMessage({ from, type: "text", text: "agent please" });
  assert.ok(first.notifyOwner.includes(from));
  assert.equal((await handleMessage({ from, type: "text", text: "hello?" })).reply, null);
  const cmd = await handleMessage({ from: "923001111111", type: "text", text: `bot on ${from}` });
  assert.match(cmd.reply, /on/);
  assert.ok((await handleMessage({ from, type: "text", text: "hello" })).reply);
});
