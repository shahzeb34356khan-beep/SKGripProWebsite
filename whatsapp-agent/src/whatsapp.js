/**
 * WhatsApp helpers for the Render / Node server: settings come from .env.
 * The sending code lives in whatsapp-client.js and the webhook parsing in webhook.js,
 * which the Cloudflare Worker shares.
 *
 * Two providers are supported (WHATSAPP_PROVIDER in .env):
 *   meta      - Meta's WhatsApp Cloud API directly (default)
 *   dualhook  - Dualhook (https://dualhook.com). Same API shape, but sent through
 *               api.dualhook.com with a dh_live_ key, and the number can stay in the
 *               WhatsApp Business app at the same time (Coexistence).
 */
import crypto from "node:crypto";
import { createWhatsAppClient } from "./whatsapp-client.js";

export { extractMessages, extractEchoes } from "./webhook.js";

export const PROVIDER = (process.env.WHATSAPP_PROVIDER || "meta").toLowerCase() === "dualhook" ? "dualhook" : "meta";

let client = null;
const api = () => (client ||= createWhatsAppClient({
  provider: PROVIDER,
  token: PROVIDER === "dualhook" ? process.env.DUALHOOK_API_KEY : process.env.WHATSAPP_TOKEN,
  phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID,
  graphVersion: process.env.GRAPH_API_VERSION,
}));

export const sendText = (to, text) => api().sendText(to, text);
export const forwardMedia = (to, media, caption) => api().forwardMedia(to, media, caption);
export const markReadAndTyping = (messageId) => api().markReadAndTyping(messageId);

/** Checks the X-Hub-Signature-256 header so only Meta can call the webhook. */
export function validSignature(rawBody, header, appSecret) {
  if (!appSecret || !header || !header.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const given = header.slice(7);
  return given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}
