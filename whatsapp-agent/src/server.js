/**
 * SK GRIP PRO WhatsApp auto-reply server.
 *   GET  /webhook  - Meta's one-time webhook verification
 *   POST /webhook  - incoming WhatsApp messages
 *   GET  /         - health check
 */
import http from "node:http";
import { handleMessage, handleEcho, catalog } from "./agent.js";
import { aiEnabled } from "./ai.js";
import { alreadySeen, rememberRelay } from "./memory.js";
import { PROVIDER, extractEchoes, extractMessages, forwardMedia, markReadAndTyping, sendText, validSignature } from "./whatsapp.js";

const PORT = Number(process.env.PORT || 3000);
const required = PROVIDER === "dualhook"
  ? ["DUALHOOK_API_KEY", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_VERIFY_TOKEN", "WEBHOOK_SECRET"]
  : ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Missing settings in .env: ${missing.join(", ")}. See .env.example.`);
  process.exit(1);
}
if (PROVIDER === "dualhook" && !/^[A-Za-z0-9_-]{16,}$/.test(process.env.WEBHOOK_SECRET)) {
  console.error("WEBHOOK_SECRET must be at least 16 letters/numbers (it is part of your secret webhook address).");
  process.exit(1);
}

/*
 * Who may POST to the webhook:
 *  - meta:     Meta signs every call with your App secret (X-Hub-Signature-256), checked here.
 *  - dualhook: Meta signs with Dualhook's app secret, which nobody else can know, so the
 *              signature can't be checked. Instead the webhook address contains a long
 *              secret (/webhook/<WEBHOOK_SECRET>) and the payload shape is validated.
 */
const SECRET_PATH = PROVIDER === "dualhook" ? `/webhook/${process.env.WEBHOOK_SECRET}` : null;
const isWebhookPath = (p) => p === "/webhook" || (SECRET_PATH && p === SECRET_PATH);

function authorizedPost(pathname, raw, headers) {
  if (PROVIDER === "dualhook") return pathname === SECRET_PATH;
  return validSignature(raw, headers["x-hub-signature-256"], process.env.WHATSAPP_APP_SECRET);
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

  if (req.method === "GET" && isWebhookPath(url.pathname)) {
    const ok = url.searchParams.get("hub.mode") === "subscribe" &&
      url.searchParams.get("hub.verify_token") === process.env.WHATSAPP_VERIFY_TOKEN;
    res.writeHead(ok ? 200 : 403, { "Content-Type": "text/plain" });
    return res.end(ok ? url.searchParams.get("hub.challenge") : "Forbidden");
  }

  if (req.method === "POST" && isWebhookPath(url.pathname)) {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 1_000_000) req.destroy(); else chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      if (!authorizedPost(url.pathname, raw, req.headers)) {
        res.writeHead(401);
        return res.end();
      }
      let payload;
      try {
        payload = JSON.parse(raw.toString("utf8"));
      } catch {
        res.writeHead(400);
        return res.end();
      }
      if (payload?.object !== "whatsapp_business_account" || !Array.isArray(payload.entry)) {
        res.writeHead(400);
        return res.end();
      }
      // Answer Meta immediately (also for events we don't use); reply to the customer in the background.
      res.writeHead(200);
      res.end();
      for (const echo of extractEchoes(payload)) {
        console.log(`[app] owner replied to ${echo.to} from the WhatsApp Business app; bot paused for that chat`);
        handleEcho(echo);
      }
      extractMessages(payload).forEach(enqueue);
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
  console.log(`${catalog.store.name} WhatsApp agent listening on :${PORT} (provider: ${PROVIDER})`);
  if (SECRET_PATH) console.log("Webhook address: https://<your-app>/webhook/<WEBHOOK_SECRET>");
  console.log(`Replies: ${aiEnabled() ? "Claude AI (keyword replies as backup)" : "keyword replies (set ANTHROPIC_API_KEY for AI)"}`);
  console.log(`Loaded ${catalog.products.length} products from the website files.`);
});
