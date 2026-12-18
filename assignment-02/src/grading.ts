import path from 'node:path';
import { z } from 'zod';
import type { LLM } from './client.js';
import { CostsSchema } from './client.js';
import type { Config } from './config.js';
import { debugLog } from './config.js';
import { loadPrompt } from './prompts/index.js';
import { ContextSchema, SessionSchema } from './interview.js';
import {
  EventSchema,
  ScorecardSchema,
  type ProbeMap,
  type Scorecard,
  type TranscriptEvent,
} from './schemas.js';
import { loadSchema, readJsonl, safeSlug, saveJson } from './storage.js';

export interface Exchange {
  qid: string;
  stage: string;
  events: TranscriptEvent[];
  answers: string[];
}

export function exchangesFrom(events: TranscriptEvent[]): Map<string, Exchange> {
  const groups = new Map<string, Exchange>();
  for (const event of events) {
    if (!event.qid || !['question', 'followup', 'answer'].includes(event.kind)) {
      continue;
    }
    let group = groups.get(event.qid);
    if (!group) {
      group = { qid: event.qid, stage: event.stage, events: [], answers: [] };
      groups.set(event.qid, group);
    }
    group.events.push(event);
    if (event.kind === 'answer' && event.role === 'candidate') {
      group.answers.push(event.text);
    }
  }
  return groups;
}

export const QuoteValidationSchema = z.record(
  z.string(),
  z.object({ valid: z.boolean(), status: z.string() }).strict(),
);

export type QuoteValidation = z.infer<typeof QuoteValidationSchema>;

export const SavedScorecardSchema = ScorecardSchema.extend({
  quote_validation: QuoteValidationSchema,
  cost: CostsSchema,
  grader_model: z.string(),
}).strict();

export function validateGrades(
  card: Scorecard,
  events: TranscriptEvent[],
  probes: ProbeMap,
  config?: Config,
): QuoteValidation {
  const groups = exchangesFrom(events);
  const answered = [...groups.values()].filter((g) => g.answers.length).map((g) => g.qid);
  const ids = card.exchanges.map((g) => g.qid);

  const probeIds = new Set(probes.probes.map((p) => p.id));
  const validation: QuoteValidation = {};
  for (const grade of card.exchanges) {
    if (grade.probe_ids.some((id) => !probeIds.has(id))) {
      throw new Error('Grader referenced an unknown probe-map ID.');
    }
    const valid =
      Boolean(grade.evidence_quote.trim()) &&
      Boolean(groups.get(grade.qid)?.answers.some((a) => a.includes(grade.evidence_quote)));
    validation[grade.qid] = {
      valid,
      status: valid ? 'verified' : 'INVALID — not verbatim in candidate answer',
    };
    if (config) {
      debugLog(config, 'grading', { qid: grade.qid, scores: grade.scores, quoteValid: valid });
    }
  }
  return validation;
}

export async function gradeSession(
  config: Config,
  modelClient: LLM,
  sessionId: string,
): Promise<void> {
  safeSlug(sessionId);
  const folder = path.join(config.root, 'data/interviews', sessionId);
  const data = await loadSchema(path.join(folder, 'context.json'), ContextSchema);
  const meta = await loadSchema(path.join(folder, 'session.json'), SessionSchema);
  const events = await readJsonl(path.join(folder, 'transcript.jsonl'), EventSchema);
  const answeredQuestionIds = [...exchangesFrom(events).values()]
    .filter((exchange) => exchange.answers.length > 0)
    .map((exchange) => exchange.qid);

  if (answeredQuestionIds.length === 0) {
    throw new Error('No answered exchanges to grade. Transcript was preserved.');
  }

  const allowedProbeIds = data.probe_map.probes.map((probe) => probe.id);
  const probeIdsSchema =
    allowedProbeIds.length > 0 ? z.array(z.enum(allowedProbeIds)) : z.array(z.string()).max(0);

  const exchangeSchema = ScorecardSchema.shape.exchanges.element.extend({
    probe_ids: probeIdsSchema,
  });
  const questionSchemas: Record<string, z.ZodType<Scorecard['exchanges'][number]>> = {};

  for (const questionId of answeredQuestionIds) {
    questionSchemas[questionId] = exchangeSchema.extend({ qid: z.literal(questionId) });
  }

  const gradingSchema = ScorecardSchema.extend({
    exchanges: z.object(questionSchemas).strict(),
  });

  modelClient.sessionId = sessionId;
  meta.grading_status = 'pending';
  await saveJson(path.join(folder, 'session.json'), meta);
  try {
    // Fresh messages, separate from the interviewer prompt/state; the interviewer never grades itself.
    const result = await modelClient.structured(
      'grader',
      await loadPrompt('grader'),
      {
        transcript: events,
        resume: data.resume,
        target: data.target,
        probe_map: data.probe_map,
        allowed_probe_ids: allowedProbeIds,
        answered_question_ids: answeredQuestionIds,
      },
      gradingSchema,
      'Scorecard',
    );

    const card: Scorecard = { ...result, exchanges: Object.values(result.exchanges) };
    const validation = validateGrades(card, events, data.probe_map, config);

    // todo: save the scorecard and debug msg
    await saveJson(path.join(folder, 'scorecard.json'), {
      ...card,
      quote_validation: validation,
      cost: await modelClient.costs(sessionId),
      grader_model: config.models.grader,
    });

    meta.grading_status = 'completed';

  } catch (error) {
    meta.grading_status = 'failed';
    throw error;
  } finally {
    meta.cost = await modelClient.costs(sessionId);
    await saveJson(path.join(folder, 'session.json'), meta);
  }
}
