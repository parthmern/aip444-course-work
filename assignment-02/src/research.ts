import path from 'node:path';
import { z } from 'zod';
import { tool, type LLM, type Message } from './client.js';
import type { Config } from './config.js';
import { debugLog } from './config.js';
import { loadSystemPrompt } from './prompts/index.js';
import {
  PostingFileSchema,
  ResearchDraftSchema,
  ResearchSchema,
  SearchSchema,
  type PostingFile,
  type Research,
} from './schemas.js';
import { appendJson, digest, exists, listFiles, loadSchema, now, saveJson } from './storage.js';
import { extractPosting } from './workflows.js';

export interface SearchResult {
  title: string;
  url: string;
  content: string;
}

export type SearchFn = (query: string, key: string) => Promise<SearchResult[]>;

const SearchResponseSchema = z.object({
  results: z.array(z.object({ title: z.string(), url: z.string(), content: z.string() })),
});

export async function webSearch(query: string, key: string): Promise<SearchResult[]> {
  try {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        search_depth: 'basic',
        max_results: 4,
        include_answer: false,
        include_raw_content: false,
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      throw new Error('Search unavailable');
    }
    const data = SearchResponseSchema.parse(await response.json());
    return data.results
      .slice(0, 4)
      .filter((r) => /^https?:\/\//.test(r.url))
      .map((r) => ({
        title: r.title.slice(0, 300),
        url: r.url,
        content: r.content.slice(0, 1800),
      }));
  } catch {
    throw new Error('Tavily search failed; retry only within the remaining search budget.');
  }
}

export async function researchTarget(
  config: Config,
  modelClient: LLM,
  target: PostingFile,
  search: SearchFn = webSearch,
): Promise<Research> {

  const sourceUrls = new Set<string>();
  let searches = 0;
  let turns = 0;
  let rejected = 0;
  let finished = false;
  const findings: Research['findings'] = [];
  const limitations: string[] = [];

  modelClient.attemptLimits.research = config.researchTurns;
  const initialAttempts = modelClient.attempts.research ?? 0;

  if (!config.tavilyKey) {
    limitations.push('TAVILY_API_KEY is not configured so company research unavailable.');
  } else {
    const tools = [
      tool('web_search', 'Search the public web for relevant company information.', SearchSchema),
      tool(
        'finish_research',
        'Save findings with exact source URLs returned by web_search and uncertainty.',
        ResearchDraftSchema,
      ),
    ];

    const messages: Message[] = [
      {
        role: 'system',
        content: await loadSystemPrompt('research', {
          searchLimit: config.searchLimit,
          researchTurns: config.researchTurns,
        }),
      },
      { role: 'user', content: JSON.stringify(target.posting) },
    ];

    for (; turns < config.researchTurns; turns++) {
      try {
        const message = await modelClient.chat('research', messages, {
          tools,
          tool_choice: 'required',
        });

        messages.push(message);   // maintain [] arr of msgs

        const calls = message.tool_calls ?? [];
        if (calls.length !== 1) {
          rejected++;

          if (!calls.length) {
            debugLog(config, 'tool-result', {
              timestamp: now(),
              phase: 'research',
              turn: turns + 1,
              status: 'rejected',
              reason: 'Expected one tool call, received conversational output.',
              rejected,
            });
          }

          for (const call of calls) {
            const toolDetails = {
              timestamp: now(),
              phase: 'research',
              turn: turns + 1,
              tool: call.function.name,
              callId: call.id,
            };

            debugLog(config, 'tool-call', {
              ...toolDetails,
              argumentChars: call.function.arguments.length,
            });
            debugLog(config, 'tool-result', {
              ...toolDetails,
              status: 'rejected',
              reason: 'Expected exactly one tool call; no batch actions were executed.',
              receivedCalls: calls.length,
              rejected,
            });

            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: 'Rejected: exactly one tool per turn.',
            });
          }

          if (!calls.length) {
            messages.push({
              role: 'user',
              content: 'Use exactly one tool, not conversational text.',
            });
          }

          if (rejected >= 3) {
            break;
          }

          continue;
        }
        const call = calls[0]!;
        const startedAt = Date.now();
        const toolDetails = {
          phase: 'research',
          target: target.slug,
          turn: turns + 1,
          tool: call.function.name,
          callId: call.id,
          modelRequestsRemaining: Math.max(
            0,
            config.researchTurns - (modelClient.attempts.research ?? initialAttempts),
          ),
        };

        debugLog(config, 'tool-call', {
          timestamp: now(),
          ...toolDetails,
          argumentChars: call.function.arguments.length,
          searchesRemaining: config.searchLimit - searches,
        });

        let result: unknown;
        let rejectionReason = 'Invalid tool arguments.';
        try {
          const args: unknown = JSON.parse(call.function.arguments);

          if (call.function.name === 'web_search') {

            const { query } = SearchSchema.parse(args);

            if (searches >= config.searchLimit) {
              rejectionReason = 'Search limit reached; finish with available evidence.';
              throw new Error(`Search budget exhausted; finish with available evidence because current searchLimit is ${config.searchLimit}.`);
            }

            searches++;

            debugLog(config, 'research-search', {
              ...toolDetails,
              query,
              searchesRemaining: config.searchLimit - searches,
            });

            rejectionReason = 'Web search failed.';
            const results = await search(query, config.tavilyKey);
            results.forEach((r) => sourceUrls.add(r.url));
            result = { results, searches_remaining: config.searchLimit - searches };

            rejectionReason = 'Could not save research trace.';
            await appendJson(
              path.join(config.root, `data/targets/${target.slug}.research-trace.jsonl`),
              {
                timestamp: now(),
                query,
                source_urls: results.map((r) => r.url),
                result_count: results.length,
              },
            );

            debugLog(config, 'tool-result', {
              timestamp: now(),
              ...toolDetails,
              status: 'completed',
              elapsedMs: Date.now() - startedAt,
              resultCount: results.length,
              uniqueSources: sourceUrls.size,
              searchesRemaining: config.searchLimit - searches,
            });
          } else if (call.function.name === 'finish_research') {

            // more like called before final call.
            const draft = ResearchDraftSchema.parse(args);
            if (draft.findings.some((f) => !sourceUrls.has(f.source_url))) {
              rejectionReason = 'A cited URL was not returned by web_search.';
              throw new Error('Cited URL was not returned by search.');
            }
            findings.push(...draft.findings);
            limitations.push(...draft.limitations);
            finished = true;

            debugLog(config, 'tool-result', {
              timestamp: now(),
              ...toolDetails,
              status: 'completed',
              elapsedMs: Date.now() - startedAt,
              findings: draft.findings.length,
              limitations: draft.limitations.length,
              uniqueSources: sourceUrls.size,
              searchesRemaining: config.searchLimit - searches,
            });

            break; // exit loop done
            
          } else {
            rejectionReason = 'Unknown research tool.';
            throw new Error('Unknown research tool.');
          }
        } catch (error) {

          rejected++;

          const reason =
            error instanceof z.ZodError
              ? 'Tool arguments failed schema validation.'
              : error instanceof SyntaxError
                ? 'Tool arguments are not valid JSON.'
                : rejectionReason;

          result = { error: reason };

          debugLog(config, 'tool-result', {
            timestamp: now(),
            ...toolDetails,
            status: 'rejected',
            elapsedMs: Date.now() - startedAt,
            reason,
            rejected,
            searchesRemaining: config.searchLimit - searches,
          });
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        if (rejected >= 3) {
          break;
        }
      } catch {
        limitations.push('Model/API failure prevented completion of research.');
        break;
      }
    }
    if (!finished) {
      limitations.push(
        `Research did not complete within agent limits; do not infer missing findings because current researchTurns is ${config.researchTurns}.`,
      );
    }
    if (finished && !findings.length) {
      limitations.push('No supported findings were available.');
    }
  }
  const status =
    finished && findings.length && !limitations.length
      ? 'available'
      : sourceUrls.size
        ? 'partial'
        : 'unavailable';

  const result: Research = {
    status,
    researched_at: now(),
    target_sha256: target.source_sha256,
    findings,
    limitations,
    searches,
    model_turns: (modelClient.attempts.research ?? initialAttempts) - initialAttempts,
    source_urls: [...sourceUrls].sort(),
  };

  await saveJson(path.join(config.root, `data/targets/${target.slug}.research.json`), result);
  console.error(
    `[research] ${status}; ${searches} searches, ${result.model_turns} model requests.`,
  );
  return result;
}

export async function setupTarget(
  config: Config,
  modelClient: LLM,
  file: string,
  refresh = false,
  search?: SearchFn,
): Promise<string> {

  const target = await extractPosting(
    file,
    path.join(config.root, 'data/targets'),
    modelClient,
    config,
  );

  // TODO: this can be commented out for now, but we can enable this

  // const cached = path.join(config.root, `data/targets/${target.slug}.research.json`);
  // if (!refresh && (await exists(cached))) {
  //   const research = await loadSchema(cached, ResearchSchema);
  //   if (research.target_sha256 === target.source_sha256) {
  //     console.error(`[cache] Using research: ${research.status}`);
  //     return target.slug;
  //   }
  // }

  await researchTarget(config, modelClient, target, search);

  return target.slug;
}
