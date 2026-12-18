import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import OpenAI from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod';
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from 'openai/resources/chat/completions';
import { z } from 'zod';
import type { Config, Purpose } from './config.js';
import { debugLog } from './config.js';
import { loadPrompt } from './prompts/index.js';
import { appendJson, exists, now, readJsonl } from './storage.js';

export type Message = ChatCompletionMessageParam;

const ToolCallSchema = z.object({
  id: z.string(),
  type: z.literal('function'),
  function: z.object({ name: z.string(), arguments: z.string() }),
});

const AssistantSchema = z.object({
  role: z.literal('assistant'),
  content: z.string().nullable(),
  tool_calls: z.array(ToolCallSchema).optional(),
});

export interface Assistant {
  role: 'assistant';
  content: string | null;
  tool_calls?: z.infer<typeof ToolCallSchema>[];
}

export interface ChatOptions {
  tools: ChatCompletionTool[];
  tool_choice: 'required';
  // The agent loop enforces one call per turn; omit optional provider-specific controls.
}

export const CostRowSchema = z
  .object({
    timestamp: z.string(),
    session_id: z.string().nullable(),
    purpose: z.string(),
    model: z.string(),
    generation_id: z.string().nullable(),
    prompt_tokens: z.number().nonnegative(),
    completion_tokens: z.number().nonnegative(),
    usd: z.number().nonnegative(),
    estimated: z.boolean(),
    response_received: z.boolean(),
  })
  .strict();

export interface Costs {
  usd: number;
  estimated: boolean;
  llm_calls: number;
  prompt_tokens: number;
  completion_tokens: number;
}

export const CostsSchema = z
  .object({
    usd: z.number(),
    estimated: z.boolean(),
    llm_calls: z.number(),
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
  })
  .strict();

export interface LLM {
  sessionId: string | null;
  attempts: Partial<Record<Purpose, number>>;
  attemptLimits: Partial<Record<Purpose, number>>;
  chat(purpose: Purpose, messages: Message[], options: ChatOptions): Promise<Assistant>;
  structured<T>(
    purpose: Purpose,
    instruction: string,
    data: unknown,
    schema: z.ZodType<T>,
    name: string,
  ): Promise<T>;
  costs(sessionId?: string): Promise<Costs>;
}

export function tool(name: string, description: string, schema: z.ZodType): ChatCompletionTool {
  return {
    type: 'function',
    function: { name, description, parameters: z.toJSONSchema(schema, { target: 'draft-7' }) },
  };
}

// Formatted file using codex
export class Router implements LLM {
  sessionId: string | null = null;

  attempts: Partial<Record<Purpose, number>> = {};

  attemptLimits: Partial<Record<Purpose, number>> = {};

  private readonly sdk: OpenAI;

  readonly ledger: string;

  constructor(
    readonly config: Config,
    sdk?: OpenAI,
    private readonly sleep: (ms: number) => Promise<unknown> = delay,
  ) {
    this.ledger = path.join(config.root, 'data/costs.jsonl');
    this.sdk =
      sdk ??
      new OpenAI({
        apiKey: config.apiKey || 'not-configured',
        baseURL: 'https://openrouter.ai/api/v1',
        maxRetries: 0,
        timeout: 75000,
      });
  }

  async costs(sessionId?: string): Promise<Costs> {
    let rows = (await exists(this.ledger)) ? await readJsonl(this.ledger, CostRowSchema) : [];

    if (sessionId) {
      rows = rows.filter((row) => row.session_id === sessionId);
    }

    const totals: Costs = {
      usd: 0,
      estimated: false,
      llm_calls: rows.length,
      prompt_tokens: 0,
      completion_tokens: 0,
    };

    for (const row of rows) {
      totals.usd += row.usd;
      totals.estimated ||= row.estimated;
      totals.prompt_tokens += row.prompt_tokens;
      totals.completion_tokens += row.completion_tokens;
    }

    return {
      ...totals,
      usd: Number(totals.usd.toFixed(8)),
    };
  }

  private async record(purpose: Purpose, reservation: number, response?: unknown): Promise<void> {
    const info = z
      .object({
        id: z.string().optional(),
        model: z.string().optional(),
        usage: z
          .object({
            prompt_tokens: z.number().nonnegative().optional(),
            completion_tokens: z.number().nonnegative().optional(),
            cost: z.number().nonnegative().nullish(),
          })
          .nullish(),
      })
      .safeParse(response);
    const body = info.success ? info.data : undefined;
    const actual = body?.usage?.cost;
    const row = {
      timestamp: now(),
      session_id: this.sessionId,
      purpose,
      model: body?.model ?? this.config.models[purpose],
      generation_id: body?.id ?? null,
      prompt_tokens: body?.usage?.prompt_tokens ?? 0,
      completion_tokens: body?.usage?.completion_tokens ?? 0,
      usd: actual ?? reservation,
      estimated: actual == null,
      response_received: response !== undefined,
    };
    await appendJson(this.ledger, CostRowSchema.parse(row));
    debugLog(this.config, 'model', row);
  }

  private async complete(
    purpose: Purpose,
    messages: Message[],
    options: Partial<ChatOptions> & {
      response_format?: ReturnType<typeof zodResponseFormat>;
    },
  ): Promise<Assistant> {
    if (!this.config.apiKey) {
      throw new Error('Set OPENROUTER_API_KEY in .env.');
    }
    if (JSON.stringify(messages).length > this.config.maxContextChars) {
      throw new Error('Context limit reached. Shorten inputs/answers; transcript is preserved.');
    }
    const request = {
      model: this.config.models[purpose],
      messages,
      // temperature: 0.2,  // test without it
      max_tokens: this.config.maxOutputTokens,
      ...options,
      ...{ provider: { require_parameters: true } },
    };
    // Conservatively reserve one token per serialized UTF-8 byte, including schemas/tools.
    const requestBytes = Buffer.byteLength(JSON.stringify(request));
    const estimatedInputCost = (requestBytes * this.config.inputRate) / 1_000_000;
    const estimatedOutputCost = (this.config.maxOutputTokens * this.config.outputRate) / 1_000_000;
    const reservation = estimatedInputCost + estimatedOutputCost;

    for (let attempt = 0; attempt < 3; attempt++) {
      if ((this.attempts[purpose] ?? 0) >= (this.attemptLimits[purpose] ?? Infinity)) {
        throw new Error(`${purpose} model request limit reached (including retries).`);
      }
      if ((await this.costs()).usd + reservation > this.config.maxSpend) {
        throw new Error(
          'Local spending limit reached. Inspect costs before changing MAX_SPEND_USD in src/constants.ts.',
        );
      }
      this.attempts[purpose] = (this.attempts[purpose] ?? 0) + 1;
      let response;
      try {
        response = await this.sdk.chat.completions.create(request);
      } catch (error) {
        const status = error instanceof OpenAI.APIError ? error.status : undefined;
        const retryable = status === undefined || status === 429 || status >= 500;
        if (retryable) {
          await this.record(purpose, reservation);
        }
        debugLog(this.config, 'api-failure', {
          purpose,
          model: this.config.models[purpose],
          attempt: attempt + 1,
          status: status ?? 'transport',
        });
        if (retryable && attempt < 2) {
          await this.sleep(1000 * 2 ** attempt);
          continue;
        }

        if (status === 404) {
          throw new Error(
            `OpenRouter HTTP 404: no compatible endpoint for ${this.config.models[purpose]} with the requested parameters. Check ${purpose.toUpperCase()}_MODEL and provider availability.`,
          );
        }

        throw new Error(
          status
            ? `OpenRouter HTTP ${status}. Check key, credits, model and provider support.`
            : 'OpenRouter connection failed after three attempts.',
        );
      }
      await this.record(purpose, reservation, response);
      const choice = response.choices[0];
      if (!choice || !['stop', 'tool_calls'].includes(choice.finish_reason)) {
        throw new Error(
          'OpenRouter response incomplete or refused. Check model or increase MAX_OUTPUT_TOKENS in src/constants.ts.',
        );
      }
      const parsed = AssistantSchema.safeParse(choice.message);
      if (!parsed.success) {
        throw new Error('OpenRouter returned an invalid assistant message.');
      }
      return {
        role: 'assistant',
        content: parsed.data.content,
        ...(parsed.data.tool_calls ? { tool_calls: parsed.data.tool_calls } : {}),
      };
    }
    throw new Error('OpenRouter retry limit reached.');
  }

  async chat(purpose: Purpose, messages: Message[], options: ChatOptions): Promise<Assistant> {
    return this.complete(purpose, messages, options);
  }

  async structured<T>(
    purpose: Purpose,
    instruction: string,
    data: unknown,
    schema: z.ZodType<T>,
    name: string,
  ): Promise<T> {
    const safety = await loadPrompt('safety');

    const messages: Message[] = [
      { role: 'system', content: `${safety}\n${instruction}` },
      { role: 'user', content: JSON.stringify(data) },
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      const message = await this.complete(purpose, messages, {
        response_format: zodResponseFormat(schema, name),
      });
      try {
        const result = schema.safeParse(JSON.parse(message.content ?? ''));
        if (result.success) {
          debugLog(this.config, 'validation', { name, valid: true });
          return result.data;
        }
      } catch {
        // TODO: do something like warning ...
      }
      debugLog(this.config, 'validation', { name, valid: false, attempt: attempt + 1 });
      messages.push(
        { role: 'assistant', content: message.content ?? '' },
        {
          role: 'user',
          content: 'Output failed schema validation. Return a complete valid object.',
        },
      );
    }
    throw new Error(`Invalid structured ${name} output after two attempts.`);
  }
}
