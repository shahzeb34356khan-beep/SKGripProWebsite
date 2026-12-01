/**
 * In-memory state: recent chat history per customer, processed message IDs
 * (WhatsApp may deliver the same webhook twice) and human-handoff pauses.
 * Resets when the server restarts, which is fine for an auto-reply bot.
 */
const MAX_TURNS = 20;           // messages kept per customer
const HISTORY_TTL = 24 * 3600e3; // forget chats idle for 24h
const SEEN_MAX = 5000;

const chats = new Map(); // phone -> { messages: [], updated: number }
const seen = new Set();
const paused = new Map(); // phone -> until timestamp

export function alreadySeen(messageId) {
  if (!messageId) return false;
  if (seen.has(messageId)) return true;
  seen.add(messageId);
  if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value);
  return false;
}

export function getHistory(phone) {
  const chat = chats.get(phone);
  if (!chat || Date.now() - chat.updated > HISTORY_TTL) return [];
  return chat.messages;
}

export function addTurn(phone, role, text) {
  const messages = getHistory(phone).slice();
  const last = messages[messages.length - 1];
  // Claude needs alternating roles: merge back-to-back messages from the same side.
  if (last && last.role === role) last.content = `${last.content}\n${text}`;
  else messages.push({ role, content: text });
  while (messages.length > MAX_TURNS || (messages.length && messages[0].role !== "user")) messages.shift();
  chats.set(phone, { messages, updated: Date.now() });
}

export function pauseBot(phone, hours) {
  paused.set(phone, Date.now() + hours * 3600e3);
}

export function isPaused(phone) {
  const until = paused.get(phone);
  if (!until) return false;
  if (Date.now() > until) { paused.delete(phone); return false; }
  return true;
}

export function resumeBot(phone) {
  paused.delete(phone);
}

/* Relay: remembers which customer each message forwarded to the owner belongs to,
   so the owner can swipe-reply to it on WhatsApp. */
const RELAY_MAX = 5000;
const relayed = new Map(); // forwarded message id -> customer phone

export function rememberRelay(messageId, customer) {
  if (!messageId) return;
  relayed.set(messageId, customer);
  if (relayed.size > RELAY_MAX) relayed.delete(relayed.keys().next().value);
}

export function customerForRelay(messageId) {
  return relayed.get(messageId) || null;
}
