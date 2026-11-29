import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatOpenAI } from "@langchain/openai";
import { LlmConfigError } from "@/lib/llm/errors";
import type { ModelSelection } from "@/lib/llm/providers";

export interface ChatModelOptions {
  maxTokens: number;
  callbacks?: BaseCallbackHandler[];
}

const MAX_RETRIES = 2;

/**
 * Claude Sonnet/Opus 5.x reject any temperature other than the default (the
 * LangChain wrapper throws), so it is only set for models that accept it.
 */
function acceptsTemperature(selection: ModelSelection): boolean {
  if (selection.provider !== "anthropic") return true;
  return !/^claude-(sonnet|opus|fable|mythos)-5/.test(selection.model);
}

function requireKey(name: "OPENAI_API_KEY" | "ANTHROPIC_API_KEY"): string {
  const key = process.env[name]?.trim();
  if (!key) throw new LlmConfigError(`${name} is not configured`);
  return key;
}

export function getChatModel(
  selection: ModelSelection,
  options: ChatModelOptions,
): BaseChatModel {
  const temperature = acceptsTemperature(selection) ? { temperature: 0 } : {};
  if (selection.provider === "anthropic") {
    return new ChatAnthropic({
      model: selection.model,
      apiKey: requireKey("ANTHROPIC_API_KEY"),
      maxTokens: options.maxTokens,
      maxRetries: MAX_RETRIES,
      callbacks: options.callbacks,
      ...temperature,
    });
  }
  return new ChatOpenAI({
    model: selection.model,
    apiKey: requireKey("OPENAI_API_KEY"),
    maxTokens: options.maxTokens,
    maxRetries: MAX_RETRIES,
    callbacks: options.callbacks,
    ...temperature,
  });
}
