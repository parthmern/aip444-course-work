import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import * as constants from './constants.js';

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const purposes = ['extraction', 'analysis', 'research', 'interview', 'grader'] as const;

export type Purpose = (typeof purposes)[number];

export interface Config {
  root: string;
  debug: boolean;
  apiKey: string;
  tavilyKey: string;
  models: Record<Purpose, string>;
  maxOutputTokens: number;
  maxContextChars: number;
  maxPdfChars: number;
  searchLimit: number;
  researchTurns: number;
  interviewTurns: number;
  mainPerStage: number;
  mainPerSession: number;
  followups: number;
  maxAnswerChars: number;
  maxSpend: number;
  inputRate: number;
  outputRate: number;
}

export function createConfig(root = projectRoot, debug = false, env = process.env): Config {
  const defaultModel = 'openai/gpt-4o-mini';

  const config: Config = {
    root: path.resolve(root),
    debug,
    apiKey: env.OPENROUTER_API_KEY ?? '',
    tavilyKey: env.TAVILY_API_KEY ?? '',
    models: {
      extraction: env.EXTRACTION_MODEL ?? defaultModel,
      analysis: env.ANALYSIS_MODEL ?? defaultModel,
      research: env.RESEARCH_MODEL ?? defaultModel,
      interview: env.INTERVIEW_MODEL ?? defaultModel,
      grader: env.GRADER_MODEL ?? defaultModel,
    },

    maxOutputTokens: constants.MAX_OUTPUT_TOKENS,
    maxContextChars: constants.MAX_CONTEXT_CHARS,
    maxPdfChars: constants.MAX_PDF_CHARS,
    searchLimit: constants.RESEARCH_SEARCH_LIMIT,
    researchTurns: constants.RESEARCH_TURN_LIMIT,
    interviewTurns: constants.INTERVIEW_TURN_LIMIT,
    mainPerStage: constants.MAIN_PER_STAGE,
    mainPerSession: constants.MAIN_PER_SESSION,
    followups: constants.FOLLOWUPS_PER_QUESTION,
    maxAnswerChars: constants.MAX_ANSWER_CHARS,
    maxSpend: constants.MAX_SPEND_USD,
    inputRate: constants.EST_INPUT_USD_PER_MILLION,
    outputRate: constants.EST_OUTPUT_USD_PER_MILLION,
  };
  if (config.mainPerSession < 3 || config.interviewTurns < 6) {
    throw new Error('Allow at least three main questions and six model turns for three stages.');
  }
  return config;
}

export function loadConfig(root = projectRoot, debug = false): Config {
  // Follow the labs: assignment-local values, then the existing repository-root .env.
  dotenv.config({
    path: [path.join(root, '.env'), path.resolve(projectRoot, '../../.env')],
    quiet: true,
  });
  return createConfig(root, debug);
}

export function debugLog(config: Config, category: string, details: unknown): void {
  if (config.debug) {
    let message = JSON.stringify(details) ?? 'null';

    for (const key of [config.apiKey, config.tavilyKey]) {
      if (key) {
        message = message.replaceAll(key, '[REDACTED]');
      }
    }

    console.error(`[debug:${category}] ${message}`);
  }
}
