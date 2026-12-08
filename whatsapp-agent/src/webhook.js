/** Reads WhatsApp webhook payloads (no Node-only imports, so the Cloudflare Worker can use it too). */

const defaultPhoneNumberId = () => globalThis.process?.env?.WHATSAPP_PHONE_NUMBER_ID;

const MEDIA_TYPES = ["image", "video", "document", "audio", "sticker"];

/** True when a webhook change belongs to our phone number (ignores other numbers on the same account). */
function forOurNumber(value, ours) {
  const theirs = value?.metadata?.phone_number_id;
  return !ours || !theirs || String(theirs) === String(ours);
}

/** Pulls incoming customer messages out of a webhook payload. */
export function extractMessages(payload, phoneNumberId = defaultPhoneNumberId()) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field && change.field !== "messages") continue;
      const value = change.value || {};
      if (!forOurNumber(value, phoneNumberId)) continue;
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
export function extractEchoes(payload, phoneNumberId = defaultPhoneNumberId()) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== "smb_message_echoes") continue;
      const value = change.value || {};
      if (!forOurNumber(value, phoneNumberId)) continue;
      for (const e of value.message_echoes || []) {
        if (!e.to) continue;
        out.push({ to: e.to, type: e.type, text: e.type === "text" ? e.text?.body || "" : "" });
      }
    }
  }
  return out;
}
