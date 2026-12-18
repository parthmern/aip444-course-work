#!/usr/bin/env node
import { mkdir, open, rm } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { Router, type LLM } from './client.js';
import { loadConfig, projectRoot, type Config } from './config.js';
import { gradeSession } from './grading.js';
import { CandidateStopped, conduct, SessionSchema, type AnswerFn } from './interview.js';
import { renderReport } from './report.js';
import { setupTarget } from './research.js';
import { EventSchema } from './schemas.js';
import { loadSchema, readJsonl, saveJson } from './storage.js';
import { analyzeMarket, buildProfile } from './workflows.js';

export async function withProjectLock<T>(root: string, task: () => Promise<T>): Promise<T> {
  await mkdir(root, { recursive: true });
  const file = path.join(root, '.coach.lock');
  let handle;
  try {
    handle = await open(file, 'wx');
  } catch {
    throw new Error(
      'Another coach command holds .coach.lock. If it crashed, remove the stale lock only after stopping that process.',
    );
  }
  try {
    await handle.writeFile(String(process.pid));
    await handle.close();
    return await task();
  } finally {
    await handle.close();
    await rm(file, { force: true });
  }
}

export function terminalAnswers(maxChars: number): { ask: AnswerFn; close: () => void } {
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY),
  });
  const iterator = readline[Symbol.asyncIterator]();
  const stop = (): void => {
    readline.close();
  };
  readline.on('SIGINT', stop);
  process.on('SIGINT', stop);
  return {
    ask: async (text) => {
      console.log(
        `\nCoach: ${text}\n(Answer on one line; /quit stops and preserves this session.)`,
      );
      while (true) {
        process.stdout.write('You: ');
        const next = await iterator.next();
        if (next.done || next.value.trim() === '/quit') {
          throw new CandidateStopped();
        }
        const answer = next.value.trim();
        if (!answer) {
          console.log('Enter an answer, or /quit.');
        } else if (answer.length > maxChars) {
          console.log(`Please shorten your answer to ${maxChars} characters.`);
        } else {
          return answer;
        }
      }
    },
    close: () => {
      process.off('SIGINT', stop);
      readline.close();
    },
  };
}

const help = `Interview Coach — TypeScript workflows and bounded agents

  npm run coach -- analyze-market [--postings DIR] [--force]
  npm run coach -- build-profile [--resume PDF]
  npm run coach -- target PDF [--refresh-research]
  npm run coach -- interview --target SLUG
  npm run coach -- grade SESSION_ID
  npm run coach -- report SESSION_ID
  npm run coach -- costs

Options: --debug (metadata to stderr), --root DIR (data/.env directory), --help
`;

export async function runInterview(
  config: Config,
  modelClient: LLM,
  targetSlug: string,
): Promise<void> {
  const terminal = terminalAnswers(config.maxAnswerChars);
  let sessionId: string;

  try {
    sessionId = await conduct(config, modelClient, targetSlug, terminal.ask);
  } finally {
    terminal.close();
  }

  const folder = path.join(config.root, 'data/interviews', sessionId);
  const events = await readJsonl(path.join(folder, 'transcript.jsonl'), EventSchema);
  const hasAnswers = events.some((event) => event.role === 'candidate' && event.kind === 'answer');

  if (!hasAnswers) {
    const session = await loadSchema(path.join(folder, 'session.json'), SessionSchema);
    session.grading_status = 'skipped';
    await saveJson(path.join(folder, 'session.json'), session);

    throw new Error(
      `No answers were recorded, so grading was skipped. Start a new session: npm run interview -- --target ${targetSlug}`,
    );
  }

  try {
    await gradeSession(config, modelClient, sessionId);

    const reportPath = await renderReport(config, sessionId);
    console.log('Report:', reportPath);
  } catch (error) {
    console.error(
      `Session preserved. Grading/report pending; retry: npm run coach -- grade ${sessionId}`,
    );
    throw error;
  }
}

// =============== main entry point ===============
export async function main(args = process.argv.slice(2)): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        debug: { type: 'boolean' },
        root: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        postings: { type: 'string' },
        force: { type: 'boolean' },
        resume: { type: 'string' },
        target: { type: 'string' },
        'refresh-research': { type: 'boolean' },
      },
    });

    if (values.help || !positionals.length) {
      console.log(help);
      return 0;
    }
    const command = positionals[0] as string;

    const validCommands = [
      'analyze-market',
      'build-profile',
      'target',
      'interview',
      'grade',
      'report',
      'costs',
    ];
    const expectsFileOrSession = ['target', 'grade', 'report'].includes(command);
    const expectedArguments = expectsFileOrSession ? 2 : 1;
    const isKnownCommand = validCommands.includes(command);
    const hasExpectedArguments = positionals.length === expectedArguments;

    if (!isKnownCommand || !hasExpectedArguments) {
      throw new Error('Invalid command or arguments. Run npm run coach -- --help.');
    }

    const config = loadConfig(
      values.root ? path.resolve(values.root) : projectRoot,
      values.debug ?? false,
    );

    return await withProjectLock(config.root, async () => {
      const modelClient = new Router(config);
      switch (command) {
        // operation: 1
        case 'analyze-market':
          await analyzeMarket(
            config,
            modelClient,
            values.postings ? path.resolve(values.postings) : undefined,
            values.force,
          );
          break;
        // operation: 2
        case 'build-profile':
          await buildProfile(
            config,
            modelClient,
            values.resume ? path.resolve(values.resume) : undefined,
          );
          break;

        // operation: 3
        case 'target':
          console.log(
            'Target slug:',
            await setupTarget(
              config,
              modelClient,
              path.resolve(positionals[1]!),
              values['refresh-research'],
            ),
          );
          break;
        case 'interview': {
          if (!values.target) {
            throw new Error('interview requires --target SLUG.');
          }

          await runInterview(config, modelClient, values.target);
          break;
        }
        case 'grade':
          await gradeSession(config, modelClient, positionals[1]!);
          console.log('Report:', await renderReport(config, positionals[1]!));
          break;
        case 'report':
          console.log(await renderReport(config, positionals[1]!));
          break;
        case 'costs':
          console.log(JSON.stringify(await modelClient.costs(), null, 2));
          break;
      }
      return 0;
    });
  } catch (error) {
    // Zod errors contain input values. Never dump them or provider response bodies to stderr.
    if (error instanceof z.ZodError) {
      console.error('Schema validation failed; inspect or regenerate the relevant JSON.');
    } else if (error instanceof Error) {
      console.error(error.message);
    } else {
      console.error('Command failed.');
    }

    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
