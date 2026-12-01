/** WhatsApp Cloud API helpers: send messages, mark as read, verify webhook signatures. */
import crypto from "node:crypto";

const API = () =>
  `https://graph.facebook.com/${process.env.GRAPH_API_VERSION || "v21.0"}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;

async function call(body) {
  try {
    return await post(body);
  } catch (e) {
    console.error(`[whatsapp] network error: ${e.cause?.code || e.message}`);
    return false;
  }
}

async function post(body) {
  const res = await fetch(API(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
  });
  if (!res.ok) {
    console.error(`[whatsapp] ${res.status}: ${await res.text()}`);
    return false;
  }
  return true;
}

export function sendText(to, text, replyToMessageId) {
  return call({
    recipient_type: "individual",
    to,
    type: "text",
    text: { preview_url: true, body: text.slice(0, 4096) },
    ...(replyToMessageId ? { context: { message_id: replyToMessageId } } : {}),
  });
}

/** Shows blue ticks and a "typing…" indicator while the reply is prepared. */
export function markReadAndTyping(messageId) {
  return call({ status: "read", message_id: messageId, typing_indicator: { type: "text" } });
}

/** Checks the X-Hub-Signature-256 header so only Meta can call the webhook. */
export function validSignature(rawBody, header, appSecret) {
  if (!appSecret || !header || !header.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const given = header.slice(7);
  return given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

/** Pulls incoming customer messages out of a webhook payload. */
export function extractMessages(payload) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const names = Object.fromEntries((value.contacts || []).map((c) => [c.wa_id, c.profile?.name || ""]));
      for (const m of value.messages || []) {
        let text = "";
        if (m.type === "text") text = m.text?.body || "";
        else if (m.type === "button") text = m.button?.text || "";
        else if (m.type === "interactive") {
          text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || "";
        } else if (["image", "video", "document"].includes(m.type)) text = m[m.type]?.caption || "";
        out.push({ id: m.id, from: m.from, name: names[m.from] || "", type: m.type, text });
      }
    }
  }
  return out;
}
