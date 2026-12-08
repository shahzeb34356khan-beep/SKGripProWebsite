/**
 * Render / Node version of the bot's brain: the shared logic in core.js, with chat
 * state kept in memory (memory.js) and settings read from .env.
 */
import { loadCatalog } from "./catalog.js";
import { createAgent, normalizeNumber } from "./core.js";
import { aiReply } from "./ai.js";
import * as memory from "./memory.js";

const catalog = loadCatalog();

const agent = createAgent({
  catalog,
  state: memory,
  aiReply,
  ownerNumber: process.env.OWNER_NOTIFY_NUMBER,
  handoffHours: process.env.HUMAN_HANDOFF_HOURS,
  coexistence: (process.env.WHATSAPP_PROVIDER || "").toLowerCase() === "dualhook",
});

export const { handleMessage, handleEcho } = agent;
export { catalog, normalizeNumber };
