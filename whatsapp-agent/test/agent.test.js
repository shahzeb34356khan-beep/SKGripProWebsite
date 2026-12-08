import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

delete process.env.ANTHROPIC_API_KEY; // tests use keyword replies only
process.env.OWNER_NOTIFY_NUMBER = "923001111111";

const { loadCatalog } = await import("../src/catalog.js");
const { ruleReply } = await import("../src/rules.js");
const { buildSystemPrompt } = await import("../src/prompt.js");
const { validSignature, extractMessages, extractEchoes } = await import("../src/whatsapp.js");
const { handleMessage, handleEcho, normalizeNumber } = await import("../src/agent.js");
const memory = await import("../src/memory.js");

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

const OWNER = "923001111111";
const toOwner = (actions) => actions.filter((a) => a.to === OWNER);
const toCustomer = (actions, c) => actions.filter((a) => a.to === c);

test("normalizes phone numbers", () => {
  assert.equal(normalizeNumber("03001234567"), "923001234567");
  assert.equal(normalizeNumber("+92 300 1234567"), "923001234567");
  assert.equal(normalizeNumber("12"), null);
});

test("extracts media and swipe-reply context", () => {
  const payload = { entry: [{ changes: [{ value: { messages: [
    { id: "w2", from: "1", type: "image", image: { id: "m1", mime_type: "image/jpeg", caption: "broken" }, context: { id: "w0" } },
  ] } }] }] };
  const [m] = extractMessages(payload);
  assert.deepEqual(m.media, { type: "image", id: "m1", mime_type: "image/jpeg" });
  assert.equal(m.text, "broken");
  assert.equal(m.replyTo, "w0");
});

test("handoff: owner is alerted, customer messages are forwarded, owner can swipe-reply", async () => {
  const c = "923009999999";
  const first = await handleMessage({ from: c, name: "Ali", type: "text", text: "agent please" });
  assert.equal(toCustomer(first, c).length, 1);
  const alert = toOwner(first)[0];
  assert.match(alert.text, /needs a human/);
  assert.equal(alert.relayFor, c);

  // While paused the customer gets no bot reply; the owner gets the message.
  const fwd = await handleMessage({ from: c, name: "Ali", type: "text", text: "my grip arrived broken" });
  assert.equal(toCustomer(fwd, c).length, 0);
  assert.match(toOwner(fwd)[0].text, /my grip arrived broken/);
  assert.equal(toOwner(fwd)[0].relayFor, c);

  // Owner swipe-replies to the forwarded message.
  memory.rememberRelay("wamid.fwd1", c);
  const relay = await handleMessage({ from: OWNER, type: "text", text: "Sorry! Please send a photo.", replyTo: "wamid.fwd1" });
  assert.deepEqual(relay.map((a) => [a.to, a.text]), [[c, "Sorry! Please send a photo."]]);
  assert.ok(relay[0].ifFailed);

  // Owner gives the chat back to the bot.
  const on = await handleMessage({ from: OWNER, type: "text", text: `bot on ${c}` });
  assert.match(on[0].text, /answering/);
  const back = await handleMessage({ from: c, type: "text", text: "hello" });
  assert.equal(toCustomer(back, c).length, 1);
});

test("owner 'reply <number>' command sends to the customer and pauses the bot", async () => {
  const c = "923008888888";
  const r = await handleMessage({ from: OWNER, type: "text", text: "reply 0300 8888888 Your order is confirmed ✅\nThanks!" });
  assert.deepEqual(r.map((a) => [a.to, a.text]), [[c, "Your order is confirmed ✅\nThanks!"]]);
  const next = await handleMessage({ from: c, type: "text", text: "great" });
  assert.equal(toCustomer(next, c).length, 0); // owner is handling it
  assert.equal(toOwner(next).length, 1);
});

test("customer photos are acknowledged and forwarded to the owner", async () => {
  const c = "923007777777";
  const media = { type: "image", id: "m9", mime_type: "image/jpeg" };
  const r = await handleMessage({ from: c, type: "image", text: "", media });
  assert.match(toCustomer(r, c)[0].text, /photo/);
  const fwd = toOwner(r)[0];
  assert.deepEqual(fwd.media, media);
  assert.equal(fwd.relayFor, c);
});

test("owner gets help for unknown messages, reactions are ignored", async () => {
  assert.match((await handleMessage({ from: OWNER, type: "text", text: "hi" }))[0].text, /Swipe-reply/);
  assert.deepEqual(await handleMessage({ from: "923006666666", type: "reaction", text: "" }), []);
});

test("coexistence: owner replying from the WhatsApp Business app pauses the bot for that chat", async () => {
  const c = "923005555555";
  const payload = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "smb_message_echoes", value: {
    metadata: { phone_number_id: "123" },
    message_echoes: [{ from: "923454827323", to: c, id: "e1", type: "text", text: { body: "Hi, Rs 2500 for the stand" } }],
  } }] }] };
  const echoes = extractEchoes(payload);
  assert.deepEqual(echoes, [{ to: c, type: "text", text: "Hi, Rs 2500 for the stand" }]);
  assert.deepEqual(extractMessages(payload), []); // echoes are not customer messages
  handleEcho(echoes[0]);
  const next = await handleMessage({ from: c, type: "text", text: "ok I want 2" });
  assert.equal(toCustomer(next, c).length, 0); // the owner is talking to them now
  assert.equal(toOwner(next).length, 1);
});

test("ignores webhook events for other numbers and username-only senders", () => {
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
  const msg = (pid, from) => ({ entry: [{ changes: [{ field: "messages", value: {
    metadata: { phone_number_id: pid }, messages: [{ id: "x", ...(from ? { from } : {}), type: "text", text: { body: "hi" } }],
  } }] }] });
  assert.equal(extractMessages(msg("123", "92300")).length, 1);
  assert.equal(extractMessages(msg("999", "92300")).length, 0);
  assert.equal(extractMessages(msg("123", null)).length, 0);
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
});
