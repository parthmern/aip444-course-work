import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { zodFunction } from 'openai/helpers/zod';
import { z } from 'zod';

const execFileAsync = promisify(execFile);
const MAX_READ_LINES = 500;
const MAX_SEARCH_MATCHES = 100;
const MAX_MATCH_LENGTH = 80;
const MAX_FILE_CONTENT_CHARS = 8_000;

const ReadFileArguments = z.object({
  file_path: z.string().describe('Repository-relative path to read.'),
  start_line: z.number().int().nullable().describe('First line, or null to start at line 1.'),
  end_line: z.number().int().nullable().describe('Last line, or null to read up to 500 lines.'),
}).strict();

const RipgrepArguments = z.object({
  search_pattern: z.string().describe('Ripgrep regex pattern to search for.'),
}).strict();

export const reviewerTools = [
  zodFunction({
    name: 'read_file',
    description: 'Read a repository file. Reads at most 500 lines and returns a JSON result.',
    parameters: ReadFileArguments,
  }),
  zodFunction({
    name: 'ripgrep',
    description: 'Search repository text. Returns up to 100 matching lines in a JSON result.',
    parameters: RipgrepArguments,
  }),
];

async function readRepositoryFile(repoRoot: string, input: unknown): Promise<string> {
  const { file_path, start_line, end_line } = ReadFileArguments.parse(input);
  const text = await readFile(path.resolve(repoRoot, file_path), 'utf8');
  const lines = text.split('\n');

  const first = start_line ?? 1;
  const last = end_line ?? first + MAX_READ_LINES - 1;
  const selected = lines.slice(first - 1, Math.min(last, first + MAX_READ_LINES - 1));
  const content = selected.map((line, index) => `${first + index}: ${line}`)
    .join('\n')
    .slice(0, MAX_FILE_CONTENT_CHARS);

  return JSON.stringify({
    file_path,
    start_line: first,
    end_line: selected.length ? first + selected.length - 1 : null,
    total_lines: lines.length,
    content,
    truncated: last > first + MAX_READ_LINES - 1 || content.length === MAX_FILE_CONTENT_CHARS,
  });
}


// USE AI agent here for this tool regex finder full function ===========
async function searchRepository(repoRoot: string, input: unknown): Promise<string> {
  const { search_pattern } = RipgrepArguments.parse(input);
  try {
    const result = await execFileAsync(
      'rg',
      ['--line-number', '--no-heading', '--color', 'never', '--glob', '!.git/**', search_pattern, '.'],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 1_000_000,
        timeout: 10_000,
        windowsHide: true,
      },
    );
    return formatSearchResults(search_pattern, result.stdout);
  } catch (error: unknown) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 1) {
      return formatSearchResults(search_pattern, '');
    }
    throw error;
  }
}

function formatSearchResults(search_pattern: string, output: string): string {
  const allMatches = output.trim() ? output.trim().split(/\r?\n/) : [];
  const matches = allMatches.slice(0, MAX_SEARCH_MATCHES).map((match) => match.slice(0, MAX_MATCH_LENGTH));
  return JSON.stringify({
    search_pattern,
    matches,
    match_count: matches.length,
    truncated: allMatches.length > matches.length ||
      allMatches.some((match) => match.length > MAX_MATCH_LENGTH),
  });
}

export async function executeReviewerTool(
  name: string,
  args: unknown,
  repoRoot: string,
): Promise<string> {
  try {
    if (name === 'read_file') return await readRepositoryFile(repoRoot, args);
    if (name === 'ripgrep') return await searchRepository(repoRoot, args);
    throw new Error(`Unsupported reviewer tool: ${name}`);
  } catch (error: unknown) {
    return JSON.stringify({
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
