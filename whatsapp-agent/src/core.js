/**
 * The brain, shared by the Render server (src/agent.js) and the Cloudflare Worker (worker/).
 * It decides what to send for each incoming WhatsApp message and returns a list of
 * "actions"; it never talks to WhatsApp itself, so it is easy to test.
 *
 * Action shapes:
 *   { to, text }                    send a text message
 *   { to, media, caption }          forward a customer's photo / file / voice note
 *   relayFor: "<customer>"          (optional) owner can swipe-reply to this message to answer that customer
 *   ifFailed: "<text>"              (optional) tell the owner this if sending fails
 *
 * `state` stores chat history, paused chats and the relay map. All its methods may be async:
 *   pauseBot(phone, hours), resumeBot(phone), isPaused(phone), getHistory(phone),
 *   addTurn(phone, role, text), customerForRelay(messageId)
 */
import { buildSystemPrompt } from "./prompt.js";
import { ruleReply } from "./rules.js";

/** Accepts 923001234567, +92 300 1234567 or 03001234567 (Pakistan local format). */
export function normalizeNumber(raw) {
  let n = String(raw || "").replace(/\D/g, "");
  if (/^03\d{9}$/.test(n)) n = "92" + n.slice(1);
  return n.length >= 8 && n.length <= 15 ? n : null;
}


/**
 * @param {object} opts
 * @param {object} opts.catalog       store + products (see catalog.js)
 * @param {object} opts.state         storage, see above
 * @param {(system: string, history: object[]) => Promise<object|null>} opts.aiReply  null = use keyword replies
 * @param {string} [opts.ownerNumber] owner's personal WhatsApp number, digits only
 * @param {number} [opts.handoffHours]
 * @param {boolean} [opts.coexistence] true with Dualhook: the owner sees chats in the WhatsApp Business app
 */
export function createAgent({ catalog, state, aiReply, ownerNumber = "", handoffHours = 12, coexistence = false }) {
  const systemPrompt = buildSystemPrompt(catalog);
  ownerNumber = String(ownerNumber || "").replace(/\D/g, "");
  const HANDOFF_HOURS = Number(handoffHours) || 12;
  // With Dualhook (Coexistence) the owner sees every chat in the WhatsApp Business app,
  // so there is no need to forward customer messages to the owner's personal number.
  const COEXISTENCE = coexistence;

  const label = (msg) => `${msg.name || "Customer"} (+${msg.from})`;
  const MEDIA_WORD = { image: "photo", video: "video", document: "file", audio: "voice note", sticker: "sticker" };

  const OWNER_HELP =
    "🤖 *Bot commands* (send from this number):\n\n" +
    "*Swipe-reply* to any customer message I forwarded → your answer goes to that customer.\n" +
    "*reply 923001234567 your message* → send a message to a customer.\n" +
    "*bot on 923001234567* → the bot answers that customer again.\n" +
    "*bot off 923001234567* → you take over that chat (bot goes quiet).\n\n" +
    `Chats you take over go back to the bot automatically after ${HANDOFF_HOURS}h without a reply from you.`;

  /* ---------------------------------------------------------------- owner */

  async function relayToCustomer(customer, msg) {
    await state.pauseBot(customer, HANDOFF_HOURS); // the owner is handling this chat now
    const failed = `⚠️ Could not deliver your message to +${customer}. WhatsApp only allows replies within 24 hours of the customer's last message, or the number is wrong.`;
    if (msg.media) {
      if (msg.text) await state.addTurn(customer, "assistant", msg.text);
      return [{ to: customer, media: msg.media, caption: msg.text, ifFailed: failed }];
    }
    await state.addTurn(customer, "assistant", msg.text);
    return [{ to: customer, text: msg.text, ifFailed: failed }];
  }

  async function handleOwner(msg) {
    const owner = msg.from;
    const text = (msg.text || "").trim();

    const toggle = text.match(/^bot\s+(on|off)\s+(.+)$/i);
    if (toggle) {
      const customer = normalizeNumber(toggle[2]);
      if (!customer) return [{ to: owner, text: "Please write the number like this: bot on 923001234567" }];
      if (toggle[1].toLowerCase() === "on") {
        await state.resumeBot(customer);
        return [{ to: owner, text: `✅ The bot is answering +${customer} again.` }];
      }
      await state.pauseBot(customer, HANDOFF_HOURS);
      return [{ to: owner, text: `✅ You have taken over +${customer}. Their messages will be forwarded to you.\nSend "bot on ${customer}" to give the chat back to the bot.` }];
    }

    const reply = text.match(/^reply\s+(\+?[\d\s-]{8,20}?)\s+([\s\S]+)$/i);
    if (reply) {
      const customer = normalizeNumber(reply[1]);
      if (!customer) return [{ to: owner, text: "Please write it like this: reply 923001234567 your message" }];
      return await relayToCustomer(customer, { ...msg, text: reply[2].trim() });
    }

    // Swipe-reply to a forwarded customer message.
    const customer = msg.replyTo ? await state.customerForRelay(msg.replyTo) : null;
    if (customer && (text || msg.media)) return await relayToCustomer(customer, { ...msg, text });

    if (msg.replyTo) {
      return [{ to: owner, text: "I don't know which customer that message belongs to (the bot may have restarted). Please use: reply 923001234567 your message" }];
    }
    return [{ to: owner, text: OWNER_HELP }];
  }

  /* ------------------------------------------------------------- customer */

  /** A human is handling this chat: pass everything on to the owner, say nothing to the customer. */
  async function forwardToOwner(msg, owner) {
    if (msg.text) await state.addTurn(msg.from, "user", msg.text);
    if (!owner || COEXISTENCE) return []; // with Coexistence the owner already sees it in the app
    if (msg.media) {
      return [{
        to: owner, media: msg.media, relayFor: msg.from,
        caption: `📎 ${label(msg)}${msg.text ? `:\n${msg.text}` : ""}`,
        ifFailed: `📎 ${label(msg)} sent a ${MEDIA_WORD[msg.type] || msg.type}${msg.text ? `: "${msg.text}"` : ""}, but I could not forward it.`,
      }];
    }
    return [{ to: owner, text: `💬 ${label(msg)}:\n${msg.text || `<${msg.type}>`}`, relayFor: msg.from }];
  }

  async function handleCustomer(msg, owner) {
    // Reactions (👍 on a message) need no answer.
    if (msg.type === "reaction") return [];

    if (await state.isPaused(msg.from)) return forwardToOwner(msg, owner);

    const text = (msg.text || "").trim();

    // Photos, files and voice notes go to a human (damaged items, screenshots, questions by voice).
    if (msg.media && msg.type !== "sticker") {
      await state.pauseBot(msg.from, HANDOFF_HOURS);
      const thanks = msg.type === "audio"
        ? "Thanks for your voice note! 🎧 A team member will listen and reply soon."
        : `Thanks, we received your ${MEDIA_WORD[msg.type] || "file"}! 📎 A team member will check it and reply soon.`;
      await state.addTurn(msg.from, "user", text || `[sent a ${MEDIA_WORD[msg.type] || msg.type}]`);
      await state.addTurn(msg.from, "assistant", thanks);
      if (COEXISTENCE) {
        const alert = owner
          ? [{ to: owner, text: `📎 ${label(msg)} sent a ${MEDIA_WORD[msg.type] || msg.type}. Please reply in the WhatsApp Business app.` }]
          : [];
        return [{ to: msg.from, text: thanks }, ...alert];
      }
      return [{ to: msg.from, text: thanks }, ...(await forwardToOwner({ ...msg, text: "" }, owner))];
    }

    if (!text) {
      return [{ to: msg.from, text: "Thanks for your message! 😊 Please type your question and I'll help right away." }];
    }

    await state.addTurn(msg.from, "user", text);
    let result = await aiReply(systemPrompt, await state.getHistory(msg.from));
    if (!result) result = ruleReply(text, catalog);
    await state.addTurn(msg.from, "assistant", result.text);

    const actions = [{ to: msg.from, text: result.text }];
    if (owner && result.handoff) {
      await state.pauseBot(msg.from, HANDOFF_HOURS);
      actions.push({
        to: owner, relayFor: msg.from,
        text: `🙋 ${label(msg)} needs a human.\nLast message: "${text}"\n\n` +
          (COEXISTENCE
            ? `Reply to them in the WhatsApp Business app (or swipe-reply here).\n`
            : `↩️ *Swipe-reply to this message* to answer them. Their next messages will be forwarded to you.\n`) +
          `Send "bot on ${msg.from}" to give the chat back to the bot.`,
      });
    } else if (owner && result.order) {
      const recent = (await state.getHistory(msg.from)).filter((m) => m.role === "user").slice(-5).map((m) => `- ${m.content}`).join("\n");
      actions.push({
        to: owner, relayFor: msg.from,
        text: `🛒 New order request from ${label(msg)}:\n${recent}\n\n↩️ Swipe-reply to this message to confirm price, availability and shipping with them.`,
      });
    } else if (result.handoff) {
      await state.pauseBot(msg.from, HANDOFF_HOURS);
    }
    return actions;
  }

  /**
   * Coexistence (Dualhook): the owner replied to a customer from the WhatsApp Business app.
   * The bot steps back from that chat so it doesn't talk over the owner, and remembers
   * what the owner said so its later answers make sense.
   */
  async function handleEcho(echo) {
    await state.pauseBot(echo.to, HANDOFF_HOURS);
    if (echo.text) await state.addTurn(echo.to, "assistant", echo.text);
  }

  /**
   * @param {{id?: string, from: string, name?: string, type: string, text: string,
   *          media?: {type: string, id: string, mime_type?: string, filename?: string}, replyTo?: string}} msg
   * @returns {Promise<Array<object>>} actions to carry out
   */
  async function handleMessage(msg) {
    const owner = ownerNumber;
    if (owner && msg.from === owner) return handleOwner(msg);
    return handleCustomer(msg, owner);
  }

  return { handleMessage, handleEcho };
}
