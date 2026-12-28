import { describe, expect, it, vi } from "vitest";
import {
  createAiProviderProfile,
  type AnthropicProfile,
  type OllamaProfile,
  type OpenAiCompatibleProfile,
} from "@nexora/core-model";
import {
  anthropicAdapter,
  ollamaAdapter,
  openAiCompatibleAdapter,
  type AiStreamEvent,
} from "../src/index.js";

function makeStreamResponse(chunks: string[], status = 200, contentType = "text/event-stream"): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": contentType },
  });
}

async function collectEvents(gen: AsyncGenerator<AiStreamEvent, void, unknown>): Promise<AiStreamEvent[]> {
  const out: AiStreamEvent[] = [];
  for await (const ev of gen) {
    out.push(ev);
  }
  return out;
}

describe("Multi-protocol AI provider adapters", () => {
  describe("OpenAI-compatible adapter", () => {
    const profile = createAiProviderProfile({
      name: "DeepSeek Gateway",
      protocol: "openai_compatible",
      baseUrl: "https://api.deepseek.com/v1/",
      model: "deepseek-chat",
      organization: "org_nexora",
      customHeaders: { "X-Custom-Client": "Nexora-IDE" },
    }) as OpenAiCompatibleProfile;

    it("parses SSE delta chunks, tool calls, usage and sends auth/org/custom headers", async () => {
      const chunk1 = JSON.stringify({
        choices: [{ delta: { content: "你好，" }, finish_reason: null }],
      });
      const chunk2 = JSON.stringify({
        choices: [
          {
            delta: {
              content: "ESP32-S3！",
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  function: { name: "apply_project_patch", arguments: '{"title":"demo"' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
      const chunk3 = JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: ',"actions":[]}' } }],
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      });

      const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
        makeStreamResponse([
          `data: ${chunk1}\n\n`,
          `data: ${chunk2}\n\n`,
          `data: ${chunk3}\n\n`,
          "data: [DONE]\n\n",
        ])
      );

      const events = await collectEvents(
        openAiCompatibleAdapter.streamChat({
          profile,
          apiKey: "sk-test-secret-1234567890",
          messages: [{ id: "m1", role: "user", content: "hello", createdAt: "2026-12-29T00:00:00Z" }],
          systemPrompt: "sys prompt",
          fetchImpl: mockFetch,
        })
      );

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe("https://api.deepseek.com/v1/chat/completions");
      const headers = init?.headers as Record<string, string>;
      expect(headers["Authorization"]).toBe("Bearer sk-test-secret-1234567890");
      expect(headers["OpenAI-Organization"]).toBe("org_nexora");
      expect(headers["X-Custom-Client"]).toBe("Nexora-IDE");

      const deltas = events.filter((e) => e.type === "delta").map((e) => e.text);
      expect(deltas.join("")).toBe("你好，ESP32-S3！");

      const done = events.find((e) => e.type === "done");
      expect(done?.type).toBe("done");
      if (done?.type === "done") {
        expect(done.fullText).toBe("你好，ESP32-S3！");
        expect(done.toolCalls).toHaveLength(1);
        expect(done.toolCalls[0].name).toBe("apply_project_patch");
        expect(JSON.parse(done.toolCalls[0].argumentsJson)).toEqual({ title: "demo", actions: [] });
      }
    });

    it("tests connectivity via /models and falls back to /chat/completions on 404", async () => {
      const okFetch = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
      const okRes = await openAiCompatibleAdapter.testConnection({
        profile,
        apiKey: "sk-valid-key-000000",
        fetchImpl: okFetch,
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.latencyMs).toBeGreaterThanOrEqual(1);
      expect(okRes.availableModels).toEqual(["deepseek-chat", "deepseek-reasoner"]);

      const fallbackFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 })
        );
      const fbRes = await openAiCompatibleAdapter.testConnection({
        profile,
        apiKey: "sk-valid-key-000000",
        fetchImpl: fallbackFetch,
      });
      expect(fbRes.ok).toBe(true);
      expect(fallbackFetch).toHaveBeenCalledTimes(2);

      const authFailFetch = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 401 })
      );
      const failRes = await openAiCompatibleAdapter.testConnection({
        profile,
        apiKey: "sk-bad-key",
        fetchImpl: authFailFetch,
      });
      expect(failRes.ok).toBe(false);
      expect(failRes.errorCode).toBe("HTTP_401");
      expect(failRes.errorMessage).toContain("Invalid API key");
    });
  });

  describe("Anthropic adapter", () => {
    const profile = createAiProviderProfile({
      name: "Claude Sonnet",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-20250514",
      anthropicVersion: "2023-06-01",
    }) as AnthropicProfile;

    it("parses Anthropic SSE text_delta and tool_use blocks with proper headers", async () => {
      const toolJson = JSON.stringify({ title: "fix", actions: [] });
      const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
        makeStreamResponse([
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 40 } } })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "已分析 ST7789 配置。" } })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "apply_project_patch" } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: toolJson } })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 15 } })}\n\n`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
        ])
      );

      const events = await collectEvents(
        anthropicAdapter.streamChat({
          profile,
          apiKey: "sk-ant-secret-9876543210",
          messages: [{ id: "m1", role: "user", content: "检查屏幕", createdAt: "2026-12-29T00:00:00Z" }],
          systemPrompt: "embedded helper",
          fetchImpl: mockFetch,
        })
      );

      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe("https://api.anthropic.com/v1/messages");
      const headers = init?.headers as Record<string, string>;
      expect(headers["x-api-key"]).toBe("sk-ant-secret-9876543210");
      expect(headers["anthropic-version"]).toBe("2023-06-01");

      const done = events.find((e) => e.type === "done");
      expect(done?.type).toBe("done");
      if (done?.type === "done") {
        expect(done.fullText).toBe("已分析 ST7789 配置。");
        expect(done.toolCalls).toHaveLength(1);
        expect(done.toolCalls[0].name).toBe("apply_project_patch");
      }
      const usage = events.find((e) => e.type === "usage");
      expect(usage?.type).toBe("usage");
      if (usage?.type === "usage") {
        expect(usage.usage.totalTokens).toBe(55);
      }
    });

    it("tests connectivity and reports latency or clear error", async () => {
      const okFetch = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ id: "msg_1", model: "claude-sonnet-4-20250514" }), { status: 200 })
      );
      const res = await anthropicAdapter.testConnection({
        profile,
        apiKey: "sk-ant-valid-123456",
        fetchImpl: okFetch,
      });
      expect(res.ok).toBe(true);
      expect(res.resolvedModel).toBe("claude-sonnet-4-20250514");
    });
  });

  describe("Local Ollama adapter", () => {
    const profile = createAiProviderProfile({
      name: "本地 Ollama",
      protocol: "ollama",
      model: "mimo-v2.6",
    }) as OllamaProfile;

    it("streams NDJSON chat chunks and reads token usage", async () => {
      const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
        makeStreamResponse(
          [
            JSON.stringify({ model: "mimo-v2.6", message: { role: "assistant", content: "本地模型" }, done: false }) + "\n",
            JSON.stringify({ model: "mimo-v2.6", message: { role: "assistant", content: "响应成功" }, done: false }) + "\n",
            JSON.stringify({
              model: "mimo-v2.6",
              message: { role: "assistant", content: "" },
              done: true,
              done_reason: "stop",
              prompt_eval_count: 20,
              eval_count: 10,
            }) + "\n",
          ],
          200,
          "application/x-ndjson"
        )
      );

      const events = await collectEvents(
        ollamaAdapter.streamChat({
          profile,
          messages: [{ id: "m1", role: "user", content: "hi", createdAt: "2026-12-29T00:00:00Z" }],
          fetchImpl: mockFetch,
        })
      );

      const [url] = mockFetch.mock.calls[0];
      expect(url).toBe("http://localhost:11434/api/chat");

      const done = events.find((e) => e.type === "done");
      expect(done?.type).toBe("done");
      if (done?.type === "done") {
        expect(done.fullText).toBe("本地模型响应成功");
        expect(done.finishReason).toBe("stop");
      }
    });

    it("lists models via /api/tags and detects missing model or unreachable daemon", async () => {
      const tagsFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
        new Response(
          JSON.stringify({
            models: [{ name: "mimo-v2.6:latest" }, { name: "qwen2.5-coder:7b" }],
          }),
          { status: 200 }
        )
      );

      const models = await ollamaAdapter.listModels!({ profile, fetchImpl: tagsFetch });
      expect(models).toEqual(["mimo-v2.6:latest", "qwen2.5-coder:7b"]);

      const okProbe = await ollamaAdapter.testConnection({ profile, fetchImpl: tagsFetch });
      expect(okProbe.ok).toBe(true);
      expect(okProbe.resolvedModel).toBe("mimo-v2.6:latest");

      const missingFetch = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ models: [{ name: "llama3:8b" }] }), { status: 200 })
      );
      const missingProbe = await ollamaAdapter.testConnection({ profile, fetchImpl: missingFetch });
      expect(missingProbe.ok).toBe(false);
      expect(missingProbe.errorCode).toBe("MODEL_NOT_FOUND");

      const downFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error("ECONNREFUSED 127.0.0.1:11434"));
      const downProbe = await ollamaAdapter.testConnection({ profile, fetchImpl: downFetch });
      expect(downProbe.ok).toBe(false);
      expect(downProbe.errorCode).toBe("OLLAMA_UNREACHABLE");
      expect(downProbe.errorMessage).toContain("ECONNREFUSED");
    });
  });
});
