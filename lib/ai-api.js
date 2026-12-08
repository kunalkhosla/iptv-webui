// Anthropic API backend for lib/ai.js (ANTHROPIC_API_KEY, billed per
// token). Used only while no CLAUDE_CODE_OAUTH_TOKEN is configured; to
// drop the API path, delete this file, its branch in lib/ai.js and the
// @anthropic-ai/sdk dependency.

const Anthropic = require("@anthropic-ai/sdk");

function createApiBackend({ env = process.env } = {}) {
  const models = {
    batch: env.AI_MODEL || "claude-haiku-4-5",
    assistant: env.AI_ASSISTANT_MODEL || "claude-opus-4-8",
  };
  let _client = null;
  const client = () => (_client ||= new Anthropic({ maxRetries: 1 }));

  // Parsed JSON matching `schema`, or null on a refusal / unparseable
  // reply. Throws on transport errors (lib/ai.js catches).
  async function structured({ system, user, schema, maxTokens, requestOptions }) {
    const response = await client().messages.create(
      {
        model: models.batch,
        max_tokens: maxTokens,
        system,
        output_config: { format: { type: "json_schema", schema } },
        messages: [{ role: "user", content: user }],
      },
      requestOptions,
    );
    if (response.stop_reason === "refusal") return null;
    try {
      const text = response.content.find((b) => b.type === "text")?.text;
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  // One conversation of the assistant's tool-use loop. send() /
  // results() resolve to {refused, calls:[{id,name,input}], text}.
  function assistantSession({ system, tools }) {
    const messages = [];
    async function turn(content) {
      messages.push({ role: "user", content });
      const response = await client().messages.create(
        { model: models.assistant, max_tokens: 1000, system, tools, messages },
        { timeout: 30_000, maxRetries: 1 },
      );
      if (response.stop_reason === "refusal") return { refused: true, calls: [], text: "" };
      messages.push({ role: "assistant", content: response.content });
      const calls = response.stop_reason === "tool_use"
        ? response.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, input: b.input }))
        : [];
      const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim();
      return { refused: false, calls, text };
    }
    return {
      send: (text) => turn(text),
      results: (list) => turn(list.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: JSON.stringify(r.output) }))),
      close() {},
    };
  }

  return {
    name: "api",
    models,
    structured,
    assistantSession,
    status: () => ({ backend: "api", models }),
  };
}

module.exports = { createApiBackend };
