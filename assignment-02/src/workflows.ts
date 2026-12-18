import path from 'node:path';
import type { LLM } from './client.js';
import type { Config } from './config.js';
import { debugLog } from './config.js';
import { loadPrompt } from './prompts/index.js';
import {
  MarketSchema,
  PostingFileSchema,
  PostingSchema,
  ProbeMapSchema,
  ResumeSchema,
  type Market,
  type PostingFile,
  type ProbeMap,
} from './schemas.js';
import {
  digest,
  listFiles,
  loadSchema,
  now,
  pdfText,
  saveJson,
  slugify,
  writeText,
} from './storage.js';

export const EXTRACTION_VERSION = 'posting-v1' as const; // This is common method for hashing to avoid duplicate (I implmented this once for notification duplication in our service)

export async function extractPosting(
  file: string,
  folder: string,
  modelClient: LLM,
  config: Config,
  force = false,
): Promise<PostingFile> {

  const hash = await digest(file);  // hashing

  let output = path.join(
    folder,
    `${slugify(path.basename(file, path.extname(file)))}-${hash.slice(0, 12)}.json`,
  );

  for (const cached of await listFiles(folder, '.json')) {

    if (cached.endsWith('.research.json')) {
      continue; // if research file is present, skip it 
    }

    const record = await loadSchema(cached, PostingFileSchema);

    if (record.source_sha256 === hash && record.extraction_version === EXTRACTION_VERSION) {
      if (!force) {
        // If the extracted posting is already present, skip it and return the cached record
        console.log(`[cache] Skipping extracted posting: ${record.slug}`);
        return record;
      }
      output = cached;
      break;
    }
  }

  console.log(`[extract] ${path.basename(output, '.json')}`);

  const raw = await pdfText(file, config.maxPdfChars);  // extract rawTxt from pdf

  const posting = await modelClient.structured(
    'extraction',
    await loadPrompt('posting-extraction'),
    { posting_text: raw },
    PostingSchema,
    'Posting',
  );

  const record: PostingFile = {
    slug: path.basename(output, '.json'),
    source_sha256: hash,
    extraction_version: EXTRACTION_VERSION,
    extracted_at: now(),
    raw_text: raw,
    posting,
  };

  await saveJson(output, record);
  debugLog(config, 'extraction', { slug: record.slug, chars: raw.length, valid: true });
  return record;
}

export function marketMarkdown(market: Market): string {
  const lines = [
    '# Job market analysis',
    '',
    market.summary,
    '',
    `Sample: ${market.posting_ids.length} postings.`,
    '',
  ];
  for (const [label, findings] of [
    ['Skills', market.skills],
    ['Experience', market.experience],
    ['Education', market.education],
    ['Responsibilities', market.responsibilities],
    ['Competencies', market.competencies],
  ] as const) {
    lines.push(
      `## ${label}`,
      '',
      ...findings.map(
        (f) =>
          `- **${f.item}** — ${f.posting_ids.length} of ${market.posting_ids.length}; sources: ${f.posting_ids.join(', ')}`,
      ),
      '',
    );
  }
  lines.push(
    '## Comparable salaries',
    '',
    ...market.comparable_salaries.map(
      (g) => `- ${g.currency}, ${g.period}: ${g.summary} (${g.posting_ids.join(', ')})`,
    ),
  );
  if (!market.comparable_salaries.length) {
    lines.push('No comparable salary groups were reported.');
  }
  lines.push('', '## Limitations', '', ...market.limitations.map((x) => `- ${x}`), '');
  return lines.join('\n');
}

function buildSalaryComparisons(records: PostingFile[]): Market['comparable_salaries'] {
  const groups = new Map<string, Market['comparable_salaries'][number]>();

  for (const record of records) {
    const salary = record.posting.salary;

    if (!salary || !salary.currency?.trim() || !salary.period?.trim()) {
      continue;
    }

    if (salary.minimum === null && salary.maximum === null) {
      continue;
    }

    // Use only listed amounts and units; never infer a currency or convert pay periods.
    const key = JSON.stringify([salary.currency, salary.period]);
    let group = groups.get(key);

    if (!group) {
      group = {
        currency: salary.currency,
        period: salary.period,
        posting_ids: [],
        summary: '',
      };
      groups.set(key, group);
    }

    let range: string;

    if (salary.minimum !== null && salary.maximum !== null) {
      range = `${salary.minimum}–${salary.maximum}`;
    } else if (salary.minimum !== null) {
      range = `at least ${salary.minimum}`;
    } else {
      range = `up to ${salary.maximum}`;
    }

    group.posting_ids.push(record.slug);
    group.summary += `${record.slug}: ${range}; `;
  }

  return [...groups.values()].map((group) => ({
    ...group,
    summary: group.summary.trimEnd().replace(/;$/, '.'),
  }));
}

export async function analyzeMarket(
  config: Config,
  modelClient: LLM,
  postings = path.join(config.root, 'input/postings'),
  force = false,
): Promise<void> {
  const folder = path.join(config.root, 'data/postings');

  const allPdfFiles = await listFiles(postings, '.pdf');

  for (const file of allPdfFiles) {
    await extractPosting(file, folder, modelClient, config, force);
  }
  const saved = await Promise.all(
    (await listFiles(folder, '.json')).map((file) => loadSchema(file, PostingFileSchema)),
  );

  const records = [...new Map(saved.map((r) => [r.source_sha256, r])).values()];
  if (records.length < 8) {
    throw new Error(
      `Need at least eight distinct posting PDFs; ${records.length} extracted so far. Saved work is reusable.`,
    );
  }

  const market = await modelClient.structured(
    'analysis',
    await loadPrompt('market-analysis'),
    records.map((r) => ({ id: r.slug, posting: r.posting })),
    MarketSchema,
    'MarketAnalysis',
  );

  market.comparable_salaries = buildSalaryComparisons(records);

  const comparedPostings = market.comparable_salaries.reduce(
    (count, group) => count + group.posting_ids.length,
    0,
  );
  const skippedPostings = records.length - comparedPostings;

  if (skippedPostings > 0) {
    market.limitations.push(
      `${skippedPostings} of ${records.length} postings were excluded from salary comparisons because a salary amount, currency, or pay period was missing.`,
    );
  }

  debugLog(config, 'salary-comparison', { comparedPostings, skippedPostings });


  await saveJson(path.join(config.root, 'data/analysis/market-analysis.json'), market); // saved at data/analysis/market-analysis.json
  await writeText(path.join(config.root, 'reports/market-analysis.md'), marketMarkdown(market));

  console.error(`[market] Saved analysis of ${records.length} distinct postings.`);
}

// extra: can be removed
export function probeMarkdown(map: ProbeMap): string {
  const lines = ['# Profile and probe map', '', map.honesty_note, '', '## Strengths', ''];
  for (const s of map.strengths) {
    lines.push(
      `### ${s.id}: ${s.qualification}`,
      '',
      `Evidence: ${s.resume_evidence}`,
      `Market sources: ${s.market_posting_ids.join(', ')}`,
      '',
      s.story_prompt,
      '',
    );
  }
  lines.push('## Probes', '');
  for (const p of map.probes) {
    lines.push(
      `### ${p.id}: ${p.topic} — ${p.triage}`,
      '',
      `Question: ${p.question}`,
      `Resume evidence: ${p.resume_evidence ?? 'Not present in resume'}`,
      `Market evidence: ${p.market_evidence}`,
      '',
      `Preparation: ${p.preparation}`,
      `Suggested future work: ${p.suggested_future_work ? 'yes; not a completed achievement' : 'no'}`,
      '',
    );
  }
  lines.push(
    '## Unique value',
    '',
    ...map.unique_value.map((u) => `- ${u.value} — ${u.resume_evidence}`),
    '',
  );
  return lines.join('\n');
}

export async function buildProfile(
  config: Config,
  modelClient: LLM,
  file = path.join(config.root, 'input/resume.pdf'),
): Promise<void> {

  const market = await loadSchema(
    path.join(config.root, 'data/analysis/market-analysis.json'),
    MarketSchema,
  );

  const resume = await modelClient.structured(
    'extraction',
    await loadPrompt('resume-extraction'),
    { resume_text: await pdfText(file, config.maxPdfChars) },
    ResumeSchema,
    'Resume',
  );

  await saveJson(path.join(config.root, 'data/profile/resume.json'), resume);

  const map = await modelClient.structured(
    'analysis',
    await loadPrompt('probe-map'),
    { resume, market },
    ProbeMapSchema,
    'ProbeMap',
  );

  const ids = [...map.strengths, ...map.probes].map((p) => p.id);

  await saveJson(path.join(config.root, 'data/analysis/probe-map.json'), map);
  await writeText(path.join(config.root, 'reports/probe-map.md'), probeMarkdown(map));  // extra: can be removed

  console.error('[profile] Saved resume and probe map.');
}
