/**
 * SK GRIP PRO WhatsApp auto-reply bot on Cloudflare Workers (Meta WhatsApp Cloud API).
 *
 *   GET  /         health check
 *   GET  /webhook  Meta's one-time webhook verification
 *   POST /webhook  incoming WhatsApp messages (signature checked with WHATSAPP_APP_SECRET)
 *
 * Workers forget everything between requests, so the bot's memory (chat history,
 * paused chats, relay map, already-handled message IDs) lives in one Durable Object,
 * "BotState". The webhook stores new messages there and answers Meta at once; the
 * Durable Object then replies to customers from an alarm, one customer at a time.
 */
import { DurableObject } from "cloudflare:workers";
import catalog from "./catalog-data.js";
import { createAgent } from "../src/core.js";
import { createAiReply } from "../src/ai.js";
import { createWhatsAppClient } from "../src/whatsapp-client.js";
import { extractMessages } from "../src/webhook.js";

const MAX_TURNS = 20;              // messages of history kept per customer
const HISTORY_TTL = 24 * 3600e3;   // forget chats idle for 24h
const SEEN_TTL = 2 * 24 * 3600e3;  // remember handled message IDs for 2 days
const RELAY_TTL = 7 * 24 * 3600e3; // swipe-replies work on forwards up to 7 days old
const CLEANUP_EVERY = 24 * 3600e3;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({ ok: true, bot: `${catalog.store.name} WhatsApp agent`, runtime: "cloudflare", ai: Boolean(env.ANTHROPIC_API_KEY) });
    }

    if (url.pathname !== "/webhook") return new Response("Not found", { status: 404 });

    if (request.method === "GET") {
      const ok = url.searchParams.get("hub.mode") === "subscribe" &&
        !!env.WHATSAPP_VERIFY_TOKEN && url.searchParams.get("hub.verify_token") === env.WHATSAPP_VERIFY_TOKEN;
      return new Response(ok ? url.searchParams.get("hub.challenge") : "Forbidden", { status: ok ? 200 : 403 });
    }

    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const raw = await request.arrayBuffer();
    if (raw.byteLength > 1_000_000) return new Response("Too large", { status: 413 });
    if (!(await validSignature(raw, request.headers.get("x-hub-signature-256"), env.WHATSAPP_APP_SECRET))) {
      return new Response("Bad signature", { status: 401 });
    }

    let payload;
    try {
      payload = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return new Response("Bad JSON", { status: 400 });
    }
    if (payload?.object !== "whatsapp_business_account" || !Array.isArray(payload.entry)) {
      return new Response("Unexpected payload", { status: 400 });
    }

    const messages = extractMessages(payload, env.WHATSAPP_PHONE_NUMBER_ID);
    if (messages.length) {
      // Hand the messages to the Durable Object (fast), then answer Meta.
      await env.BOT_STATE.get(env.BOT_STATE.idFromName("main")).enqueue(messages);
    }
    return new Response("OK");
  },
};

/** Checks Meta's X-Hub-Signature-256 header (HMAC-SHA256 of the raw body with the App secret). */
async function validSignature(rawBody, header, appSecret) {
  if (!appSecret || !header || !header.startsWith("sha256=")) return false;
  const given = header.slice(7);
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signature = new Uint8Array(given.match(/../g).map((h) => parseInt(h, 16)));
  return crypto.subtle.verify("HMAC", key, signature, rawBody); // constant-time comparison
}

/** The bot's memory and reply worker. One instance ("main") handles every chat. */
export class BotState extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.whatsapp = createWhatsAppClient({
      provider: "meta",
      token: env.WHATSAPP_TOKEN,
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
      graphVersion: env.GRAPH_API_VERSION,
      baseUrl: env.GRAPH_BASE_URL || undefined, // only for local testing against a fake API
    });
    this.owner = String(env.OWNER_NOTIFY_NUMBER || "").replace(/\D/g, "");
    this.agent = createAgent({
      catalog,
      state: this.chatState(),
      aiReply: createAiReply({ apiKey: env.ANTHROPIC_API_KEY, model: env.CLAUDE_MODEL }),
      ownerNumber: this.owner,
      handoffHours: env.HUMAN_HANDOFF_HOURS,
    });
  }

  /** Called by the webhook: store new messages (skipping repeats) and wake the alarm. */
  async enqueue(messages) {
    const storage = this.ctx.storage;
    const queue = (await storage.get("queue")) || [];
    let added = 0;
    for (const msg of messages) {
      if (msg.id && (await storage.get(`seen:${msg.id}`))) continue; // Meta delivers some webhooks twice
      if (msg.id) await storage.put(`seen:${msg.id}`, Date.now());
      queue.push(msg);
      added++;
    }
    if (!added) return;
    await storage.put("queue", queue);
    if (!(await storage.getAlarm())) await storage.setAlarm(Date.now());
  }

  /** Replies to queued messages. Different customers in parallel, each customer's messages in order. */
  async alarm() {
    const storage = this.ctx.storage;
    const queue = (await storage.get("queue")) || [];
    await storage.put("queue", []); // taken off first: a crash must never resend replies

    const byCustomer = new Map();
    for (const msg of queue) {
      if (!byCustomer.has(msg.from)) byCustomer.set(msg.from, []);
      byCustomer.get(msg.from).push(msg);
    }
    // Owner commands last, after the customer chats they may refer to.
    const ownerMsgs = byCustomer.get(this.owner) || [];
    byCustomer.delete(this.owner);
    await Promise.all([...byCustomer.values()].map((list) => this.processInOrder(list)));
    await this.processInOrder(ownerMsgs);

    await this.cleanupIfDue();
    // Messages that arrived while we were replying.
    if (((await storage.get("queue")) || []).length) await storage.setAlarm(Date.now());
  }

  async processInOrder(list) {
    for (const msg of list) {
      try {
        await this.process(msg);
      } catch (e) {
        console.error("[error]", msg.from, e?.stack || e);
      }
    }
  }

  async process(msg) {
    console.log(`[in] ${msg.from}: ${msg.text || `<${msg.type}>`}`);
    this.whatsapp.markReadAndTyping(msg.id).catch(() => {});
    for (const action of await this.agent.handleMessage(msg)) {
      const sentId = action.media
        ? await this.whatsapp.forwardMedia(action.to, action.media, action.caption)
        : await this.whatsapp.sendText(action.to, action.text);
      const what = action.media ? `<${action.media.type}>` : action.text.replace(/\n/g, " ").slice(0, 120);
      console.log(`[out] ${action.to}: ${what}${sentId ? "" : " (FAILED)"}`);
      if (sentId && action.relayFor) await this.ctx.storage.put(`relay:${sentId}`, { c: action.relayFor, t: Date.now() });
      // Failure notices always go to the owner (e.g. a relay outside WhatsApp's 24-hour window).
      if (!sentId && action.ifFailed && this.owner) await this.whatsapp.sendText(this.owner, action.ifFailed);
    }
  }

  /** Storage for core.js, kept in this Durable Object so it survives between requests. */
  chatState() {
    const storage = this.ctx.storage;
    return {
      async pauseBot(phone, hours) {
        await storage.put(`pause:${phone}`, Date.now() + hours * 3600e3);
      },
      async resumeBot(phone) {
        await storage.delete(`pause:${phone}`);
      },
      async isPaused(phone) {
        const until = await storage.get(`pause:${phone}`);
        if (!until) return false;
        if (Date.now() > until) { await storage.delete(`pause:${phone}`); return false; }
        return true;
      },
      async getHistory(phone) {
        const chat = await storage.get(`hist:${phone}`);
        if (!chat || Date.now() - chat.updated > HISTORY_TTL) return [];
        return chat.messages;
      },
      async addTurn(phone, role, text) {
        const chat = await storage.get(`hist:${phone}`);
        const messages = chat && Date.now() - chat.updated <= HISTORY_TTL ? chat.messages : [];
        const last = messages[messages.length - 1];
        // Claude needs alternating roles: merge back-to-back messages from the same side.
        if (last && last.role === role) last.content = `${last.content}\n${text}`;
        else messages.push({ role, content: text });
        while (messages.length > MAX_TURNS || (messages.length && messages[0].role !== "user")) messages.shift();
        await storage.put(`hist:${phone}`, { messages, updated: Date.now() });
      },
      async customerForRelay(messageId) {
        const r = await storage.get(`relay:${messageId}`);
        return r ? r.c : null;
      },
    };
  }

  /** Once a day, delete old history, handled-message IDs, relay entries and expired pauses. */
  async cleanupIfDue() {
    const storage = this.ctx.storage;
    const now = Date.now();
    if (now - ((await storage.get("lastCleanup")) || 0) < CLEANUP_EVERY) return;
    const old = [];
    for (const [key, value] of await storage.list({ prefix: "seen:" })) if (now - value > SEEN_TTL) old.push(key);
    for (const [key, value] of await storage.list({ prefix: "relay:" })) if (now - value.t > RELAY_TTL) old.push(key);
    for (const [key, value] of await storage.list({ prefix: "hist:" })) if (now - value.updated > HISTORY_TTL) old.push(key);
    for (const [key, value] of await storage.list({ prefix: "pause:" })) if (now > value) old.push(key);
    for (let i = 0; i < old.length; i += 128) await storage.delete(old.slice(i, i + 128));
    await storage.put("lastCleanup", now);
  }
}
