import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { OutputParserException } from "@langchain/core/output_parsers";
import type { z } from "zod";
import { getChatModel } from "@/lib/llm/models";
import type { TokenUsage } from "@/lib/llm/pricing";
import type { ModelSelection, ProviderId } from "@/lib/llm/providers";
import { StructuredOutputError } from "@/lib/llm/errors";
import {
  toTokenUsage,
  UsageTracker,
  type LlmOperation,
  type UsageMetadataLike,
} from "@/lib/llm/usageTracker";

export type UserContent =
  | string
  | Array<
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } }
    >;

export interface LlmCallContext {
  operation: LlmOperation;
  selection: ModelSelection;
  maxTokens: number;
  runId?: string;
  applicationId?: string;
}

export interface StructuredRequest<S extends z.ZodType> {
  schema: S;
  system: string;
  user: UserContent;
  ctx: LlmCallContext;
}

export interface TextRequest {
  system: string;
  user: UserContent;
  ctx: LlmCallContext;
}

/** First attempt plus one retry when the output does not parse. */
const MAX_ATTEMPTS = 2;

/**
 * Anthropic: mark the static system prompt cacheable (ephemeral cache). Prompts
 * under the model's minimum cacheable size are simply not cached.
 * OpenAI caches long prefixes automatically, so it gets a plain string.
 */
export function buildSystemMessage(text: string, provider: ProviderId): SystemMessage {
  if (provider === "anthropic") {
    return new SystemMessage({
      content: [{ type: "text", text, cache_control: { type: "ephemeral" } }],
    });
  }
  return new SystemMessage(text);
}

function newTracker(ctx: LlmCallContext): UsageTracker {
  return new UsageTracker({
    operation: ctx.operation,
    provider: ctx.selection.provider,
    model: ctx.selection.model,
    runId: ctx.runId,
    applicationId: ctx.applicationId,
  });
}

interface RawStructuredResult {
  raw?: { usage_metadata?: UsageMetadataLike };
  parsed?: unknown;
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

/**
 * One structured call: LangChain `withStructuredOutput` + zod validation, one retry
 * when the output does not parse. Every model call is written to `llm_usage` by the
 * attached `UsageTracker`, retries included.
 */
export async function invokeStructured<S extends z.ZodType>(
  request: StructuredRequest<S>,
): Promise<{ data: z.output<S>; usage: TokenUsage | null }> {
  const { schema, system, user, ctx } = request;
  const model = getChatModel(ctx.selection, {
    maxTokens: ctx.maxTokens,
    callbacks: [newTracker(ctx)],
  });
  const structured = model.withStructuredOutput(schema, {
    includeRaw: true,
    name: ctx.operation,
  });
  const messages = [
    buildSystemMessage(system, ctx.selection.provider),
    new HumanMessage({ content: user }),
  ];

  let lastProblem = "no parsed output";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let result: RawStructuredResult;
    try {
      result = (await structured.invoke(messages)) as unknown as RawStructuredResult;
    } catch (err) {
      if (!(err instanceof OutputParserException)) throw err;
      lastProblem = err.message;
      continue;
    }
    const checked = schema.safeParse(result.parsed);
    if (checked.success) {
      return { data: checked.data, usage: toTokenUsage(result.raw?.usage_metadata) };
    }
    lastProblem = result.parsed == null ? "no parsed output" : describeIssues(checked.error);
  }
  throw new StructuredOutputError(
    `Model output failed validation (${ctx.operation}): ${lastProblem}`,
  );
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      typeof part === "string"
        ? part
        : (part as { type?: string; text?: string }).type === "text"
          ? ((part as { text?: string }).text ?? "")
          : "",
    )
    .join("");
}

/** Free-text call (OCR / vision name). Same ledger and key handling as `invokeStructured`. */
export async function invokeText(
  request: TextRequest,
): Promise<{ text: string; usage: TokenUsage | null }> {
  const { system, user, ctx } = request;
  const model = getChatModel(ctx.selection, {
    maxTokens: ctx.maxTokens,
    callbacks: [newTracker(ctx)],
  });
  const result = await model.invoke([
    buildSystemMessage(system, ctx.selection.provider),
    new HumanMessage({ content: user }),
  ]);
  return {
    text: contentToText(result.content).trim(),
    usage: toTokenUsage(result.usage_metadata as UsageMetadataLike | undefined),
  };
}
