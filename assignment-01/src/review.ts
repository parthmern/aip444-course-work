#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';
import { OpenAI } from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod';
import type {
  ChatCompletionMessageParam,
  ChatCompletionToolMessageParam,
} from 'openai/resources/chat/completions';
import { z } from 'zod';
import { executeReviewerTool, reviewerTools } from './tools.js';
import { formatJudgeInput, formatReviewerInput } from './input-format.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_TOOL_ROUNDS = 10 as const; // can be changed in future
const MAX_DIFF_LENGTH = 95000 as const;
const REVIEWER_MODEL = "openai/gpt-6-luna" as const;
const JUDGE_MODEL = 'anthropic/claude-sonnet-5.5' as const;

const FindingSchema = z.object({
  path: z.string(),
  line: z.number().int().positive().nullable(),
  severity: z.enum(['info', 'warning', 'critical']),
  category: z.string(),
  issue: z.string(),
}).strict();
const ReviewSchema = z.object({ findings: z.array(FindingSchema) }).strict();
const JudgeResponseSchema = z.object({ report_html: z.string().min(1) }).strict();
type Review = z.infer<typeof ReviewSchema>;

interface Options {
  filePath?: string;
  outputPath?: string;
  debug: boolean;
  help: boolean;
}

interface ReviewInput {
  mode: 'FILE_MODE_SELECTED' | 'GIT_MODE_SELECTED';
  filePath?: string;
  content: string;
}

interface Reviewer {
  name: string;
  promptFile: string;
}

const reviewers: Reviewer[] = [
  { name: 'Security Auditor', promptFile: 'security-auditor.md' },
  { name: 'Maintainability Critic', promptFile: 'maintainability-critic.md' },
] as const;

// https://bun.com/reference/node/util/parseArgs
function parseOptions(args: string[]): Options {
  const { values } = parseArgs({
    args,
    options: {
      debug: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      file: { type: 'string' },
      output: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });

  return {
    ...(values.file !== undefined && { filePath: values.file }),
    ...(values.output !== undefined && { outputPath: values.output }),
    debug: values.debug ?? false,
    help: values.help ?? false,
  };
}

// util fn
function debugLog(enabled: boolean, message: string, details?: unknown): void {
  if (!enabled) return;
  const suffix = details === undefined ? '' : ` ${JSON.stringify(details, null, 2)}`;
  console.error(`[debug] ${message}${suffix}`);
}

async function findRepositoryRoot(): Promise<string> {

  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      windowsHide: true,
    });
    return stdout.trim();
  } catch {
    throw new Error('Could not locate the Git repository root.');
  }
}


async function getGitDiff(repoRoot: string): Promise<string> {
  try {
    const { stdout: diff } = await execFileAsync('git', ['diff', '--staged'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });

    if (!diff) {
      console.log('❌ No staged changes found');
      process.exit(1);
    }

    console.log(`✅ Diff found: ${diff.length} characters`);
    return diff;
  } catch (error: unknown) {
    console.log('Error while getting git diff:', error);
    process.exit(1);
  }
}

async function getReviewInput(options: Options, repoRoot: string): Promise<ReviewInput> {
  if (options.filePath) {
    const resolvedFilePath = path.resolve(process.cwd(), options.filePath);
    const relativePath = path.relative(repoRoot, resolvedFilePath);

    console.log(`Reading file...: ${relativePath}`);

    let content: string;
    try {
      content = await readFile(resolvedFilePath, 'utf8');
    } catch (error: unknown) {
      throw new Error(`Unable to read file "${options.filePath}": ${error}`);
    }

    return { mode: 'FILE_MODE_SELECTED', filePath: relativePath, content };
  } else {
    // using GIT mode
    console.log(`Reading staged Git diff... : ${repoRoot}`);
    let diff = await getGitDiff(repoRoot);
    diff =
      diff.slice(0, MAX_DIFF_LENGTH) +
      `${diff.length <= MAX_DIFF_LENGTH ? '' : '\n\n[Diff Truncated] The diff was larger than 95,000 characters.'}`;

    return { mode: 'GIT_MODE_SELECTED', content: diff };
  }

}

function parseReview(content: string | null | undefined, reviewerName: string): Review {
  if (!content) throw new Error(`${reviewerName} returned an empty response.`);
  try {
    const parsed = JSON.parse(content);
    const result = ReviewSchema.parse(parsed);
    return result;
  } catch (error: unknown) {
    throw new Error(`${reviewerName} parseReview error : ${error}`);
  }

}

async function loadPrompt(promptFile: string): Promise<string> {
  return readFile(path.join(__dirname, 'prompts', promptFile), 'utf8');
}

async function runReviewer(
  client: OpenAI,
  reviewer: Reviewer,
  input: ReviewInput,
  repoRoot: string,
  debug: boolean,
): Promise<Review> {
  debugLog(debug, `${reviewer.name} started.....`);
  const systemPrompt = await loadPrompt(reviewer.promptFile);
  const userMessage = formatReviewerInput(input);
  // sys -> user
  const messages: ChatCompletionMessageParam[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userMessage },
  ];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {


    const response = await client.chat.completions.create({
      model: REVIEWER_MODEL,
      messages,
      tools: reviewerTools,
      tool_choice: 'auto',
      response_format: zodResponseFormat(ReviewSchema, 'code_review_findings'),
    });

    const message = response.choices[0]?.message;
    if (!message) throw new Error(`${reviewer.name} returned no message.`);

    if (message.tool_calls?.length) {
      // sys -> user -> tool 
      messages.push(message);

      const toolMessages: ChatCompletionToolMessageParam[] = [];
      for (const call of message.tool_calls) {

        if (call.type !== 'function') {
          throw new Error(`${reviewer.name} requested an unsupported tool call.`);
        }

        const args = JSON.parse(call.function.arguments);

        debugLog(debug, `[TOOL] : ${reviewer.name} calling ${call.function.name}`, args);
        const result = await executeReviewerTool(call.function.name, args, repoRoot);
        debugLog(debug, `[TOOL] : ${reviewer.name} tool ${call.function.name} returned`, result.slice(0, 100));

        toolMessages.push({ role: 'tool', tool_call_id: call.id, content: result });
      }
      // sys -> user -> tool -> tool_result
      messages.push(...toolMessages);
      continue;
    }

    const review = parseReview(message.content, reviewer.name);
    debugLog(debug, `${reviewer.name} finished with ${review.findings.length} finding(s).`);
    debugLog(debug, `${reviewer.name} raw findings`, review);
    if (response.usage) debugLog(debug, `[Token Usage] ${reviewer.name} token usage`, response.usage);
    return review;
  }
  throw new Error(`${reviewer.name} exceeded the ${MAX_TOOL_ROUNDS}-round limit.`);
}

async function runJudge(
  client: OpenAI,
  input: ReviewInput,
  reviews: Review[],
  repoRoot: string,
  debug: boolean,
): Promise<string> {

  debugLog(debug, 'Lead Developer started.');
  const systemPrompt = await loadPrompt('lead-developer.md');

  const messages: ChatCompletionMessageParam[] = [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: formatJudgeInput(input, reviews.map((review, index) => ({
        reviewer: reviewers[index]?.name ?? `Reviewer ${index + 1}`,
        findings: review.findings,
      }))),
    },
  ];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {

    const response = await client.chat.completions.create({
      model: JUDGE_MODEL,
      temperature: 0.3,
      messages,
      tools: reviewerTools,
      tool_choice: 'auto',
      response_format: zodResponseFormat(JudgeResponseSchema, 'code_review_report'),
    });

    const message = response.choices[0]?.message;
    if (!message) throw new Error('Lead Developer returned no message.');

    if (message.tool_calls?.length) {
      // sys -> user -> tool
      messages.push(message);

      const toolMessages: ChatCompletionToolMessageParam[] = [];
      for (const call of message.tool_calls) {

        if (call.type !== 'function') {
          throw new Error('Lead Developer requested an unsupported tool call.');
        }

        const args = JSON.parse(call.function.arguments);
        debugLog(debug, `[TOOL] : Lead Developer calling ${call.function.name}`, args);
        const result = await executeReviewerTool(call.function.name, args, repoRoot);
        debugLog(debug, `[TOOL] : Lead Developer tool ${call.function.name} returned`, result.slice(0, 100));

        toolMessages.push({ role: 'tool', tool_call_id: call.id, content: result });
      }

      // sys -> user -> tool -> tool_result
      messages.push(...toolMessages);
      continue;
    }

    if (!message.content) throw new Error('Lead Developer returned an empty response.');
    const report = JudgeResponseSchema.parse(JSON.parse(message.content));
    debugLog(debug, 'Lead Developer finished.');
    if (response.usage) debugLog(debug, '[Token Usage] Lead Developer token usage', response.usage);
    return report.report_html;
  }
  throw new Error(`Lead Developer exceeded the ${MAX_TOOL_ROUNDS}-round limit.`);
}

function defaultReportName(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `review-${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()}-${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}.html`;
}


// ========================= Entry Point =========================
async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));

  if (options.help) {
    console.log(
      'Usage: review [--file <path>] [--output <path>] [--debug]\n' +
      '       review [--output <path>] [--debug]\n\n' +
      'With --file, review that file. Otherwise, review staged Git changes.',
    );
    return;
  }


  const repoRoot = await findRepositoryRoot();
  const currentStartDirectory = process.cwd();
  console.log('loading .env files from :', [path.join(repoRoot, '.env'), path.join(currentStartDirectory, '.env')]);
  dotenv.config({
    path: [path.join(repoRoot, '.env'), path.join(currentStartDirectory, '.env')],  // load reporoot + cwd .env files
    quiet: true,
  });


  const input = await getReviewInput(options, repoRoot);
  const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
  if (!OPENROUTER_API_KEY) {
    console.log("❌ Error: OPENROUTER_API_KEY not found");
    process.exit(1);
  }

  debugLog(options.debug, `Starting ${input.mode}....`, input.filePath ?? 'staged Git diff');
  const client = new OpenAI({
    baseURL: 'https://openrouter.ai/api/v1',
    apiKey: OPENROUTER_API_KEY
  });

  const reviews = await Promise.all(
    reviewers.map((reviewer) => runReviewer(client, reviewer, input, repoRoot, options.debug)),
  );
  const html = await runJudge(client, input, reviews, repoRoot, options.debug);
  const outputPath = path.resolve(process.cwd(), options.outputPath ?? defaultReportName());
  await writeFile(outputPath, html, 'utf8');
  console.log(`[DONE] HTML review report saved at --> ${outputPath}`);
  //exec(`start "" "${outputPath}"`);
}

main();