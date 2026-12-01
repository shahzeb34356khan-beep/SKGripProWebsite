/** The brain: decides what to reply to each customer message. Independent of WhatsApp so it can be tested. */
import { loadCatalog } from "./catalog.js";
import { buildSystemPrompt } from "./prompt.js";
import { ruleReply } from "./rules.js";
import { aiReply } from "./ai.js";
import * as memory from "./memory.js";

const catalog = loadCatalog();
const systemPrompt = buildSystemPrompt(catalog);
const HANDOFF_HOURS = Number(process.env.HUMAN_HANDOFF_HOURS || 12);

export { catalog };

/**
 * @param {{from: string, name?: string, type: string, text: string}} msg
 * @returns {Promise<{reply: string|null, notifyOwner: string|null}>}
 */
export async function handleMessage(msg) {
  const owner = (process.env.OWNER_NOTIFY_NUMBER || "").replace(/\D/g, "");
  const text = (msg.text || "").trim();

  // Owner commands: "bot on 923001234567" / "bot off 923001234567"
  if (owner && msg.from === owner) {
    const cmd = text.match(/^bot\s+(on|off)\s+\+?(\d{8,15})$/i);
    if (cmd) {
      if (cmd[1].toLowerCase() === "on") memory.resumeBot(cmd[2]);
      else memory.pauseBot(cmd[2], HANDOFF_HOURS);
      return { reply: `Bot turned ${cmd[1].toLowerCase()} for ${cmd[2]}.`, notifyOwner: null };
    }
  }

  // A human is handling this customer: stay quiet.
  if (memory.isPaused(msg.from)) return { reply: null, notifyOwner: null };

  // Stickers, voice notes, locations, etc. without any text.
  if (!text) {
    const media = ["image", "video", "document"].includes(msg.type);
    const reply = media
      ? "Thanks, we received your file! 📎 A team member will check it and reply soon."
      : "Thanks for your message! 😊 Please type your question and I'll help right away. (Voice notes: a team member will listen and reply soon.)";
    const notifyOwner = media || msg.type === "audio" ? `📎 ${msg.name || msg.from} (+${msg.from}) sent a ${msg.type}. Please check WhatsApp.` : null;
    return { reply, notifyOwner };
  }

  memory.addTurn(msg.from, "user", text);
  let result = await aiReply(systemPrompt, memory.getHistory(msg.from));
  if (!result) result = ruleReply(text, catalog);
  memory.addTurn(msg.from, "assistant", result.text);

  let notifyOwner = null;
  const who = `${msg.name || "Customer"} (+${msg.from})`;
  if (result.handoff) {
    memory.pauseBot(msg.from, HANDOFF_HOURS);
    notifyOwner = `🙋 ${who} needs a human.\nLast message: "${text}"\n\nBot is paused for this chat for ${HANDOFF_HOURS}h. Send "bot on ${msg.from}" to turn it back on.`;
  } else if (result.order) {
    const recent = memory.getHistory(msg.from).filter((m) => m.role === "user").slice(-5).map((m) => `- ${m.content}`).join("\n");
    notifyOwner = `🛒 New order request from ${who}:\n${recent}\n\nPlease confirm price, availability and shipping with them.`;
  }
  return { reply: result.text, notifyOwner };
}
