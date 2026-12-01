/**
 * Try the bot in your terminal, no WhatsApp needed:  npm run chat
 * Uses Claude if ANTHROPIC_API_KEY is set in .env, otherwise keyword replies.
 *
 * Type normally to chat as a customer.
 * Start a line with "owner:" to send it from the owner's number,
 * e.g.  owner: reply 920000000000 Hi, I can help with that
 */
import readline from "node:readline";

const CUSTOMER = "920000000000";
process.env.OWNER_NOTIFY_NUMBER ||= "920000000001";
const OWNER = process.env.OWNER_NOTIFY_NUMBER.replace(/\D/g, "");

const { handleMessage, catalog } = await import("../src/agent.js");
const { aiEnabled } = await import("../src/ai.js");
const { rememberRelay } = await import("../src/memory.js");

let counter = 0;
let lastRelayId = null;

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log(`Chatting with the ${catalog.store.name} bot (${aiEnabled() ? "Claude AI" : "keyword replies"}).`);
console.log(`You are customer +${CUSTOMER}. Start a line with "owner:" to act as the owner (+${OWNER}).`);
console.log(`As owner, start with "owner: >" to swipe-reply to the last forwarded message. Ctrl+C to quit.\n`);
rl.setPrompt("You: ");
rl.prompt();
for await (const line of rl) {
  let text = line.trim();
  if (text) {
    const asOwner = /^owner:/i.test(text);
    let replyTo;
    if (asOwner) {
      text = text.replace(/^owner:\s*/i, "");
      if (text.startsWith(">")) { text = text.slice(1).trim(); replyTo = lastRelayId; }
    }
    const actions = await handleMessage({ from: asOwner ? OWNER : CUSTOMER, name: asOwner ? "Owner" : "Test", type: "text", text, replyTo });
    if (!actions.length) console.log("\n(no reply)\n");
    for (const a of actions) {
      const who = a.to === OWNER ? "→ Owner" : "→ Customer";
      console.log(`\n${who}: ${a.text ?? `<${a.media?.type}> ${a.caption || ""}`}\n`);
      if (a.relayFor) { lastRelayId = `sim-${++counter}`; rememberRelay(lastRelayId, a.relayFor); }
    }
  }
  rl.prompt();
}
