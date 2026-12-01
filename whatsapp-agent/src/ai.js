/** AI replies with Claude. Returns null when AI is off or fails, so the caller can fall back to rules. */
import Anthropic from "@anthropic-ai/sdk";

const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
let client = null;

export function aiEnabled() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

function getClient() {
  if (!client) client = new Anthropic({ timeout: 60_000, maxRetries: 2 });
  return client;
}

/**
 * @param {string} systemPrompt
 * @param {Anthropic.Beta.BetaMessageParam[]} history  alternating user/assistant turns, ending with the user
 * @returns {Promise<{text: string, handoff: boolean, order: boolean} | null>}
 */
export async function aiReply(systemPrompt, history) {
  if (!aiEnabled()) return null;
  try {
    const response = await getClient().beta.messages.create({
      model: MODEL,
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
