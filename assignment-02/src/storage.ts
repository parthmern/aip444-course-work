import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { PDFParse } from 'pdf-parse';

export const now = (): string => new Date().toISOString();

export async function exists(file: string): Promise<boolean> {
  try {
    await readFile(file);
    return true;
  } catch (error) {
    if (isMissing(error)) {
      return false;
    }
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export async function listFiles(folder: string, extension: string): Promise<string[]> {
  try {
    return (await readdir(folder))
      .filter((name) => name.toLowerCase().endsWith(extension))
      .sort()
      .map((name) => path.join(folder, name));
  } catch (error) {
    if (isMissing(error)) {
      return [];
    }
    throw error;
  }
}

export async function digest(file: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex'); // no need to have secret key for this hash ( used for digest to avoid duplicate)
}

export function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'posting'
  );
}

export function safeSlug(value: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(value)) {
    throw new Error('Identifier must contain only letters, digits, hyphens, or underscores.');
  }
  return value;
}

export async function loadJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (error) {
    if (isMissing(error)) {
      throw new Error(`Missing ${file}. Run the preceding command first.`);
    }
    if (error instanceof SyntaxError) {
      throw new Error(`Invalid JSON in ${file}; inspect or regenerate it.`);
    }
    throw error;
  }
}

export async function loadSchema<T>(file: string, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await loadJson(file));
  if (!result.success) {
    throw new Error(`Saved data failed schema validation: ${file}. Inspect or regenerate it.`);
  }
  return result.data;
}

export async function writeText(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, 'utf8');
}

export async function saveJson(file: string, value: unknown): Promise<void> {
  await writeText(file, `${JSON.stringify(value, null, 2)}\n`);
}

export async function appendJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await appendFile(file, `${JSON.stringify(value)}\n`, 'utf8');
}

export async function readJsonl<T>(file: string, schema: z.ZodType<T>): Promise<T[]> {
  const text = await readFile(file, 'utf8');
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line, index) => {
      try {
        return schema.parse(JSON.parse(line));
      } catch {
        throw new Error(
          `Invalid JSONL at ${file}:${index + 1}. Preserve the file and inspect the damaged line.`,
        );
      }
    });
}

export async function pdfText(file: string, maxChars: number): Promise<string> {
  const parser = new PDFParse({ data: new Uint8Array(await readFile(file)) }); // just parser
  let text: string;
  try {
    const info = await parser.getInfo();
    if (info.total > 60) {
      throw new Error('PDF exceeds the 60-page limit.');
    }
    const result = await parser.getText({ pageJoiner: '' });
    text = result.text.trim();
  } catch {
    throw new Error(
      `Could not parse PDF ${path.basename(file)}.`,
    );
  } finally {
    await parser.destroy();
  }
  if (text.length < 40) {
    throw new Error(
      `${path.basename(file)} has too little extractable text. OCR scanned PDFs first.`,
    );
  }
  if (text.length > maxChars) {
    throw new Error(
      `${path.basename(file)} exceeds ${maxChars} characters; shorten the PDF (no silent truncation).`,
    );
  }
  return text;
}
