import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const { getChatModel } = vi.hoisted(() => ({ getChatModel: vi.fn() }));
vi.mock("@/lib/llm/models", () => ({ getChatModel }));

import { StructuredOutputError } from "@/lib/llm/errors";
import { buildSystemMessage, invokeStructured, invokeText } from "@/lib/llm/structured";
import { UsageTracker } from "@/lib/llm/usageTracker";

const schema = z.object({ a: z.string() });
const ctx = {
  operation: "criteria" as const,
  selection: { provider: "openai" as const, model: "gpt-4o-mini" },
  maxTokens: 100,
};
const request = { schema, system: "sys", user: "user", ctx };

const structuredInvoke = vi.fn();
const modelInvoke = vi.fn();
const withStructuredOutput = vi.fn(() => ({ invoke: structuredInvoke }));

const good = { raw: { usage_metadata: { input_tokens: 10, output_tokens: 5 } }, parsed: { a: "x" } };

beforeEach(() => {
  vi.resetAllMocks();
  withStructuredOutput.mockImplementation(() => ({ invoke: structuredInvoke }));
  getChatModel.mockReturnValue({ withStructuredOutput, invoke: modelInvoke });
});

describe("invokeStructured", () => {
  it("returns validated data and usage, wiring a ledger tracker into the model", async () => {
    structuredInvoke.mockResolvedValue(good);

    const out = await invokeStructured(request);

    expect(out.data).toEqual({ a: "x" });
    expect(out.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    const [selection, options] = getChatModel.mock.calls[0];
    expect(selection).toEqual(ctx.selection);
    expect(options.maxTokens).toBe(100);
    expect(options.callbacks[0]).toBeInstanceOf(UsageTracker);
    expect(withStructuredOutput).toHaveBeenCalledWith(schema, {
      includeRaw: true,
      name: "criteria",
    });
  });

  it("retries once when the output does not validate", async () => {
    structuredInvoke
      .mockResolvedValueOnce({ raw: {}, parsed: { a: 1 } })
      .mockResolvedValueOnce(good);

    const out = await invokeStructured(request);

    expect(structuredInvoke).toHaveBeenCalledTimes(2);
    expect(out.data).toEqual({ a: "x" });
  });

  it("throws StructuredOutputError after the retry also fails", async () => {
    structuredInvoke.mockResolvedValue({ raw: {}, parsed: null });

    const err = await invokeStructured(request).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(StructuredOutputError);
    expect((err as Error).message).toContain("criteria");
    expect(structuredInvoke).toHaveBeenCalledTimes(2);
  });

  it("does not retry provider errors", async () => {
    structuredInvoke.mockRejectedValue(new Error("401 unauthorized"));

    await expect(invokeStructured(request)).rejects.toThrow("401 unauthorized");
    expect(structuredInvoke).toHaveBeenCalledTimes(1);
  });

  it("sends system and user as messages", async () => {
    structuredInvoke.mockResolvedValue(good);

    await invokeStructured(request);

    const messages = structuredInvoke.mock.calls[0][0] as Array<{ content: unknown }>;
    expect(messages.map((m) => m.content)).toEqual(["sys", "user"]);
  });
});

describe("buildSystemMessage", () => {
  it("marks the Anthropic system prompt cacheable", () => {
    expect(buildSystemMessage("hi", "anthropic").content).toEqual([
      { type: "text", text: "hi", cache_control: { type: "ephemeral" } },
    ]);
  });

  it("keeps OpenAI's system prompt a plain string", () => {
    expect(buildSystemMessage("hi", "openai").content).toBe("hi");
  });
});

describe("invokeText", () => {
  it("joins text blocks, trims, and reports usage", async () => {
    modelInvoke.mockResolvedValue({
      content: [{ type: "text", text: " Juan " }, { type: "text", text: "Dela Cruz " }],
      usage_metadata: { input_tokens: 3, output_tokens: 2 },
    });

    const out = await invokeText({ system: "s", user: "u", ctx });

    expect(out.text).toBe("Juan Dela Cruz");
    expect(out.usage?.inputTokens).toBe(3);
  });

  it("accepts plain string content", async () => {
    modelInvoke.mockResolvedValue({ content: "  hello  " });
    expect((await invokeText({ system: "s", user: "u", ctx })).text).toBe("hello");
  });
});
