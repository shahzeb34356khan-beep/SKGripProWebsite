/**
 * Try the bot in your terminal, no WhatsApp needed:  npm run chat
 * Uses Claude if ANTHROPIC_API_KEY is set in .env, otherwise keyword replies.
 */
import readline from "node:readline";
import { handleMessage, catalog } from "../src/agent.js";
import { aiEnabled } from "../src/ai.js";

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log(`Chatting with the ${catalog.store.name} bot (${aiEnabled() ? "Claude AI" : "keyword replies"}). Ctrl+C to quit.\n`);
rl.setPrompt("You: ");
rl.prompt();
for await (const line of rl) {
  const text = line.trim();
  if (text) {
    const { reply, notifyOwner } = await handleMessage({ from: "920000000000", name: "Test", type: "text", text });
    console.log(`\nBot: ${reply ?? "(bot is paused for this chat - a human is handling it)"}\n`);
    if (notifyOwner) console.log(`[owner would be notified]\n${notifyOwner}\n`);
  }
  rl.prompt();
}
