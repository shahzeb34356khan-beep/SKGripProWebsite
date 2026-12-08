/**
 * WhatsApp helpers: send messages, forward media, mark as read, verify and read webhooks.
 *
 * Two providers are supported (WHATSAPP_PROVIDER in .env):
 *   meta      - Meta's WhatsApp Cloud API directly (default)
 *   dualhook  - Dualhook (https://dualhook.com). Same API shape, but sent through
 *               api.dualhook.com with a dh_live_ key, and the number can stay in the
 *               WhatsApp Business app at the same time (Coexistence).
 */
import crypto from "node:crypto";

export const PROVIDER = (process.env.WHATSAPP_PROVIDER || "meta").toLowerCase() === "dualhook" ? "dualhook" : "meta";

const GRAPH = () => PROVIDER === "dualhook"
  ? "https://api.dualhook.com/v25.0"
  : `https://graph.facebook.com/${process.env.GRAPH_API_VERSION || "v21.0"}`;
const AUTH = () => ({
  Authorization: `Bearer ${PROVIDER === "dualhook" ? process.env.DUALHOOK_API_KEY : process.env.WHATSAPP_TOKEN}`,
});

/** POST to the Graph API. Returns the parsed JSON, or null on any error (logged). */
async function graphPost(pathname, body, isForm = false) {
  try {
    const res = await fetch(`${GRAPH()}/${pathname}`, {
      method: "POST",
      headers: isForm ? AUTH() : { ...AUTH(), "Content-Type": "application/json" },
      body: isForm ? body : JSON.stringify(body),
    });
    if (!res.ok) {
      console.error(`[whatsapp] ${res.status}: ${await res.text()}`);
      return null;
    }
    return await res.json();
  } catch (e) {
    console.error(`[whatsapp] network error: ${e.cause?.code || e.message}`);
    return null;
  }
}

/** Sends a message. Returns the new WhatsApp message id, or null if sending failed. */
async function send(message) {
  const data = await graphPost(`${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    ...message,
  });
  return data?.messages?.[0]?.id || null;
}

export function sendText(to, text) {
  return send({ to, type: "text", text: { preview_url: true, body: String(text).slice(0, 4096) } });
}

/**
 * Re-sends a photo/video/document/voice note a customer sent us to someone else (the owner).
 * WhatsApp media ids only work for the account that received them, so the file is
 * downloaded and uploaded again. Returns the new message id, or null.
 */
async function downloadMedia(media) {
  if (PROVIDER === "dualhook") {
    // Dualhook serves the bytes itself; Meta's download URL needs a Meta token we don't have.
    const res = await fetch(`${GRAPH()}/${media.id}/content`, { headers: AUTH() });
    if (!res.ok) throw new Error(`media download ${res.status}`);
    return { bytes: await res.arrayBuffer(), mime: res.headers.get("content-type") || media.mime_type };
  }
  const metaRes = await fetch(`${GRAPH()}/${media.id}`, { headers: AUTH() });
  if (!metaRes.ok) throw new Error(`media info ${metaRes.status}`);
  const { url, mime_type } = await metaRes.json();
  const fileRes = await fetch(url, { headers: AUTH() });
  if (!fileRes.ok) throw new Error(`media download ${fileRes.status}`);
  return { bytes: await fileRes.arrayBuffer(), mime: mime_type || media.mime_type };
}

export async function forwardMedia(to, media, caption) {
  try {
    const file = await downloadMedia(media);
    const mime = (media.mime_type || file.mime || "application/octet-stream").split(";")[0];

    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", mime);
    form.append("file", new Blob([file.bytes], { type: mime }), media.filename || "file");
    const uploaded = await graphPost(`${process.env.WHATSAPP_PHONE_NUMBER_ID}/media`, form, true);
    if (!uploaded?.id) throw new Error("media upload failed");

    const type = media.type;
    const body = { id: uploaded.id };
    if (caption && type !== "audio" && type !== "sticker") body.caption = caption.slice(0, 1024);
    if (type === "document" && media.filename) body.filename = media.filename;
    return await send({ to, type, [type]: body });
  } catch (e) {
    console.error(`[whatsapp] could not forward ${media.type}: ${e.message}`);
    return null;
  }
}

/** Shows blue ticks and a "typing…" indicator while the reply is prepared. */
export function markReadAndTyping(messageId) {
  return graphPost(`${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    messaging_product: "whatsapp",
    status: "read",
    message_id: messageId,
    typing_indicator: { type: "text" },
  });
}

/** Checks the X-Hub-Signature-256 header so only Meta can call the webhook. */
export function validSignature(rawBody, header, appSecret) {
  if (!appSecret || !header || !header.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const given = header.slice(7);
  return given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

const MEDIA_TYPES = ["image", "video", "document", "audio", "sticker"];

/** True when a webhook change belongs to our phone number (ignores other numbers on the same account). */
function forOurNumber(value) {
  const ours = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const theirs = value?.metadata?.phone_number_id;
  return !ours || !theirs || String(theirs) === String(ours);
}

/** Pulls incoming customer messages out of a webhook payload. */
export function extractMessages(payload) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field && change.field !== "messages") continue;
      const value = change.value || {};
      if (!forOurNumber(value)) continue;
      const names = Object.fromEntries((value.contacts || []).map((c) => [c.wa_id, c.profile?.name || ""]));
      for (const m of value.messages || []) {
        let text = "";
        let media = null;
        if (m.type === "text") text = m.text?.body || "";
        else if (m.type === "button") text = m.button?.text || "";
        else if (m.type === "interactive") {
          text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || "";
        } else if (MEDIA_TYPES.includes(m.type)) {
          const d = m[m.type] || {};
          text = d.caption || "";
          media = { type: m.type, id: d.id, mime_type: d.mime_type, ...(d.filename ? { filename: d.filename } : {}) };
        }
        if (!m.from) {
          // Users with a WhatsApp username may hide their number; the bot needs it to reply.
          console.warn(`[webhook] message ${m.id} has no phone number (username-only user), skipped`);
          continue;
        }
        const msg = { id: m.id, from: m.from, name: names[m.from] || "", type: m.type, text };
        if (media) msg.media = media;
        if (m.context?.id) msg.replyTo = m.context.id; // set when the sender swipe-replied to a message
        out.push(msg);
      }
    }
  }
  return out;
}

/**
 * Coexistence (Dualhook): messages the owner sent from the WhatsApp Business app.
 * Returns [{ to: customer number, text }] so the bot can step back from those chats.
 */
export function extractEchoes(payload) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== "smb_message_echoes") continue;
      const value = change.value || {};
      if (!forOurNumber(value)) continue;
      for (const e of value.message_echoes || []) {
        if (!e.to) continue;
        out.push({ to: e.to, type: e.type, text: e.type === "text" ? e.text?.body || "" : "" });
      }
    }
  }
  return out;
}
