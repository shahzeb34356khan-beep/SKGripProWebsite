/**
 * WhatsApp auto-reply server (SK GRIP PRO, or the business in BUSINESS_PROFILE).
 *   GET  /webhook  - Meta's one-time webhook verification
 *   POST /webhook  - incoming WhatsApp messages
 *   GET  /         - health check
 */
import http from "node:http";
import { handleMessage, catalog } from "./agent.js";
import { aiEnabled } from "./ai.js";
import { alreadySeen, rememberRelay } from "./memory.js";
import { extractMessages, forwardMedia, markReadAndTyping, sendText, validSignature } from "./whatsapp.js";

const PORT = Number(process.env.PORT || 3000);
const required = ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Missing settings in .env: ${missing.join(", ")}. See .env.example.`);
  process.exit(1);
}

async function processMessage(msg) {
  if (alreadySeen(msg.id)) return;
  console.log(`[in] ${msg.from}: ${msg.text || `<${msg.type}>`}`);
  markReadAndTyping(msg.id).catch(() => {});
  for (const action of await handleMessage(msg)) {
    const sentId = action.media
      ? await forwardMedia(action.to, action.media, action.caption)
      : await sendText(action.to, action.text);
    const what = action.media ? `<${action.media.type}>` : action.text.replace(/\n/g, " ").slice(0, 120);
    console.log(`[out] ${action.to}: ${what}${sentId ? "" : " (FAILED)"}`);
    if (sentId && action.relayFor) rememberRelay(sentId, action.relayFor);
    // Failure notices always go to the owner (e.g. a relay outside WhatsApp's 24-hour window).
    const owner = (process.env.OWNER_NOTIFY_NUMBER || "").replace(/\D/g, "");
    if (!sentId && action.ifFailed && owner) await sendText(owner, action.ifFailed);
  }
}

// Handle one customer at a time per number so replies stay in order.
const queues = new Map();
function enqueue(msg) {
  const prev = queues.get(msg.from) || Promise.resolve();
  const next = prev.then(() => processMessage(msg)).catch((e) => console.error("[error]", e));
  queues.set(msg.from, next);
  next.finally(() => { if (queues.get(msg.from) === next) queues.delete(msg.from); });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");

  if (req.method === "GET" && url.pathname === "/webhook") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" &&
      url.searchParams.get("hub.verify_token") === process.env.WHATSAPP_VERIFY_TOKEN;
    res.writeHead(ok ? 200 : 403, { "Content-Type": "text/plain" });
    return res.end(ok ? url.searchParams.get("hub.challenge") : "Forbidden");
  }

  if (req.method === "POST" && url.pathname === "/webhook") {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 1_000_000) req.destroy(); else chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      if (!validSignature(raw, req.headers["x-hub-signature-256"], process.env.WHATSAPP_APP_SECRET)) {
        res.writeHead(401);
        return res.end();
      }
      // Answer Meta immediately; reply to the customer in the background.
      res.writeHead(200);
      res.end();
      try {
        extractMessages(JSON.parse(raw.toString("utf8"))).forEach(enqueue);
      } catch (e) {
        console.error("[webhook] bad payload", e.message);
      }
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, bot: `${catalog.store.name} WhatsApp agent`, ai: aiEnabled() }));
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, () => {
  console.log(`${catalog.store.name} WhatsApp agent listening on :${PORT}`);
  console.log(`Replies: ${aiEnabled() ? "Claude AI (keyword replies as backup)" : "keyword replies (set ANTHROPIC_API_KEY for AI)"}`);
  console.log(catalog.kind === "shop"
    ? `Business profile: ${process.env.BUSINESS_PROFILE} (${catalog.products.length} items).`
    : `Loaded ${catalog.products.length} products from the website files.`);
});
