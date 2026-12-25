import type { ClaudeCode } from "./claude-code.js";
import { cliSystemPrompt, withoutFence } from "./cli-prompt.js";
import { createSynthesisProvider } from "./operations.js";
import type { AnswerSynthesisProvider } from "./provider.js";

/** Answers through the owner's Claude Code subscription (ADR-0009 §6). */
export function createClaudeProvider({
  model,
  claude,
}: {
  model: string;
  claude: ClaudeCode;
}): AnswerSynthesisProvider {
  return createSynthesisProvider(async (question) => {
    const { text } = await claude({
      model,
      systemPrompt: cliSystemPrompt,
      input: question,
    });
    return question.schema === undefined ? text : withoutFence(text);
  });
}
