/** AI replies with Claude. Returns null when AI is off or fails, so the caller can fall back to rules. */
import Anthropic from "@anthropic-ai/sdk";

const env = () => globalThis.process?.env || {};

export function aiEnabled() {
  return Boolean(env().ANTHROPIC_API_KEY);
}

/**
 * Makes an aiReply function. Used directly by the Cloudflare Worker (keys come from its
 * bindings); the Render server uses the aiReply export below, which reads .env.
 * Returns a function that resolves to null when there is no key or the AI fails,
 * so the caller can fall back to keyword replies.
 */
export function createAiReply({ apiKey, model = "claude-opus-5-5" } = {}) {
  if (!apiKey) return async () => null;
  const client = new Anthropic({ apiKey, timeout: 60_000, maxRetries: 2 });
  return (systemPrompt, history) => callClaude(client, model || "claude-opus-5-5", systemPrompt, history);
}

let nodeReply = null;
/** Render / Node: reads ANTHROPIC_API_KEY and CLAUDE_MODEL from .env on first use. */
export function aiReply(systemPrompt, history) {
  nodeReply ||= createAiReply({ apiKey: env().ANTHROPIC_API_KEY, model: env().CLAUDE_MODEL });
  return nodeReply(systemPrompt, history);
}

/**
 * @param {Anthropic} client
 * @param {string} model
 * @param {string} systemPrompt
 * @param {Anthropic.Beta.BetaMessageParam[]} history  alternating user/assistant turns, ending with the user
 * @returns {Promise<{text: string, handoff: boolean, order: boolean} | null>}
 */
async function callClaude(client, model, systemPrompt, history) {
  try {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      // Chat replies don't need deep reasoning: low effort keeps answers fast and cheap.
      output_config: { effort: "low" },
      // If the model declines a message, the API retries it on a fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      // The system prompt is identical on every call, so cache it.
      cache_control: { type: "ephemeral" },
      system: systemPrompt,
      messages: history,
    });

    if (response.stop_reason === "refusal") return null;
    let text = response.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    if (!text) return null;

    const handoff = text.includes("[HUMAN]");
    const order = text.includes("[ORDER]");
    text = text.replace(/\[(HUMAN|ORDER)\]/g, "").trim();
    return { text, handoff, order };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      console.error("[ai] Invalid ANTHROPIC_API_KEY - using keyword replies.");
    } else if (error instanceof Anthropic.RateLimitError) {
      console.error("[ai] Rate limited - using keyword reply for this message.");
    } else if (error instanceof Anthropic.APIError) {
      console.error(`[ai] API error ${error.status}: ${error.message}`);
    } else {
      console.error("[ai] Error:", error?.message || error);
    }
    return null;
  }
}
