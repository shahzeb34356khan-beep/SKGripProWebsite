/**
 * WhatsApp sending client (no Node-only imports, so the Cloudflare Worker can use it too).
 *
 *   provider "meta"     - Meta's WhatsApp Cloud API directly, with a Meta access token
 *   provider "dualhook" - Dualhook (https://dualhook.com): same API shape, sent through
 *                         api.dualhook.com with a dh_live_ key
 */
export function createWhatsAppClient({ provider = "meta", token, phoneNumberId, graphVersion = "v21.0", baseUrl } = {}) {
  const GRAPH = () => baseUrl || (provider === "dualhook"
    ? "https://api.dualhook.com/v25.0"
    : `https://graph.facebook.com/${graphVersion || "v21.0"}`);
  const AUTH = () => ({ Authorization: `Bearer ${token}` });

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
    const data = await graphPost(`${phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      ...message,
    });
    return data?.messages?.[0]?.id || null;
  }

  function sendText(to, text) {
    return send({ to, type: "text", text: { preview_url: true, body: String(text).slice(0, 4096) } });
  }

  /**
   * Re-sends a photo/video/document/voice note a customer sent us to someone else (the owner).
   * WhatsApp media ids only work for the account that received them, so the file is
   * downloaded and uploaded again. Returns the new message id, or null.
   */
  async function downloadMedia(media) {
    if (provider === "dualhook") {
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

  async function forwardMedia(to, media, caption) {
    try {
      const file = await downloadMedia(media);
      const mime = (media.mime_type || file.mime || "application/octet-stream").split(";")[0];

      const form = new FormData();
      form.append("messaging_product", "whatsapp");
      form.append("type", mime);
      form.append("file", new Blob([file.bytes], { type: mime }), media.filename || "file");
      const uploaded = await graphPost(`${phoneNumberId}/media`, form, true);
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
  function markReadAndTyping(messageId) {
    return graphPost(`${phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      status: "read",
      message_id: messageId,
      typing_indicator: { type: "text" },
    });
  }

  return { sendText, forwardMedia, markReadAndTyping };
}
