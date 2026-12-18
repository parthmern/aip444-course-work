import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { tool, CostsSchema, type LLM, type Message } from './client.js';
import type { Config } from './config.js';
import { debugLog } from './config.js';
import { loadSystemPrompt } from './prompts/index.js';
import {
  AskFollowupSchema,
  AskQuestionSchema,
  EventSchema,
  PostingFileSchema,
  ProbeMapSchema,
  ReasonSchema,
  ResearchSchema,
  ResumeSchema,
  type TranscriptEvent,
} from './schemas.js';
import { appendJson, exists, loadSchema, now, safeSlug, saveJson } from './storage.js';

export const stages = ['resume', 'technical', 'behavioural'] as const;

export type Stage = (typeof stages)[number];

export type AnswerFn = (text: string) => Promise<string>;

type EventFn = (event: Omit<TranscriptEvent, 'timestamp' | 'stage'>) => Promise<void>;

export class CandidateStopped extends Error {
  constructor() {
    super('Candidate stopped the interview.');
  }
}

export const ContextSchema = z
  .object({
    target: PostingFileSchema,
    resume: ResumeSchema,
    probe_map: ProbeMapSchema,
    research: ResearchSchema,
  })
  .strict();

export type SessionContext = z.infer<typeof ContextSchema>;

export const SessionSchema = z
  .object({
    session_id: z.string(),
    target_slug: z.string(),
    started_at: z.string(),
    ended_at: z.string().nullable(),
    status: z.enum(['running', 'completed', 'incomplete', 'stopped', 'failed']),
    grading_status: z.enum(['pending', 'completed', 'failed', 'skipped']),
    stages: z.array(z.string()),
    reason: z.string(),
    model_turns: z.number(),
    cost: CostsSchema,
    models: z.object({ interview: z.string(), grader: z.string() }),
  })
  .strict();

export type Session = z.infer<typeof SessionSchema>;

export class InterviewState {
  stageIndex = 0;

  readonly counts: Record<Stage, number> = { resume: 0, technical: 0, behavioural: 0 };

  readonly questions: { qid: string; stage: Stage; followups: number }[] = [];

  ended = false;

  reason = '';

  constructor(readonly config: Config) {}

  get stage(): Stage {
    return stages[this.stageIndex]!;
  }

  snapshot(): object {
    return {
      current_stage: this.stage,
      main_counts: { ...this.counts },
      main_remaining: this.config.mainPerSession - this.questions.length,
      latest_qid: this.questions.at(-1)?.qid ?? null,
      followup_limit: this.config.followups,
    };
  }

  async act(name: string, args: unknown, ask: AnswerFn, emit: EventFn): Promise<unknown> {
    if (this.ended) {
      throw new Error('Session already ended.');
    }
    if (name === 'ask_question') {
      const request = AskQuestionSchema.parse(args);
      if (request.stage !== this.stage) {
        throw new Error(`Current stage is ${this.stage}; call advance_stage first.`);
      }
      if (this.counts[this.stage] >= this.config.mainPerStage) {
        throw new Error('Main question limit reached for this stage; advance or end.');
      }
      const remainingStages = stages.length - this.stageIndex - 1;
      if (this.questions.length >= this.config.mainPerSession - remainingStages) {
        throw new Error('Main question budget reserved for remaining stages; advance or end.');
      }
      const qid = `q${this.questions.length + 1}`;
      this.questions.push({ qid, stage: this.stage, followups: 0 });
      this.counts[this.stage]++;
      await emit({ role: 'interviewer', kind: 'question', text: request.text, qid, event_id: qid });
      const answer = await ask(request.text);
      await emit({ role: 'candidate', kind: 'answer', text: answer, qid, event_id: qid });
      return { qid, answer, state: this.snapshot() };
    }
    if (name === 'ask_followup') {
      const request = AskFollowupSchema.parse(args);
      const question = this.questions.at(-1);
      if (!question || question.qid !== request.qid) {
        throw new Error('Follow-ups must reference the most recent main question.');
      }
      if (question.stage !== this.stage) {
        throw new Error('Cannot follow up on a previous stage.');
      }
      if (question.followups >= this.config.followups) {
        throw new Error('Follow-up limit reached for this question.');
      }
      question.followups++;
      const followupId = `${request.qid}-f${question.followups}`;
      await emit({
        role: 'interviewer',
        kind: 'followup',
        text: request.text,
        qid: request.qid,
        event_id: followupId,
        parent_qid: request.qid,
      });
      const answer = await ask(request.text);
      await emit({
        role: 'candidate',
        kind: 'answer',
        text: answer,
        qid: request.qid,
        event_id: followupId,
        parent_qid: request.qid,
      });
      debugLog(this.config, 'followup', { qid: request.qid, followup: question.followups });
      return { qid: request.qid, followup_id: followupId, answer, state: this.snapshot() };
    }
    if (name === 'advance_stage') {
      const { reason } = ReasonSchema.parse(args);
      if (!this.counts[this.stage]) {
        throw new Error('Ask at least one main question before advancing.');
      }
      if (this.stageIndex === stages.length - 1) {
        throw new Error('Already in final stage; use end_interview.');
      }
      await emit({ role: 'system', kind: 'transition', text: reason, qid: null });
      this.stageIndex++;
      debugLog(this.config, 'transition', { stage: this.stage });
      return this.snapshot();
    }
    if (name === 'end_interview') {
      const { reason } = ReasonSchema.parse(args);
      if (!Object.values(this.counts).every(Boolean)) {
        throw new Error('Complete at least one question in each of three stages before ending.');
      }
      this.ended = true;
      this.reason = reason;
      await emit({ role: 'system', kind: 'end', text: reason, qid: null });
      return { ended: true };
    }
    throw new Error('Unknown interview tool.');
  }
}

export async function loadContext(config: Config, slug: string): Promise<SessionContext> {
  safeSlug(slug);
  const target = await loadSchema(
    path.join(config.root, `data/targets/${slug}.json`),
    PostingFileSchema,
  );
  const resume = await loadSchema(path.join(config.root, 'data/profile/resume.json'), ResumeSchema);
  const probes = await loadSchema(
    path.join(config.root, 'data/analysis/probe-map.json'),
    ProbeMapSchema,
  );
  const file = path.join(config.root, `data/targets/${slug}.research.json`);
  const research = (await exists(file))
    ? await loadSchema(file, ResearchSchema)
    : ResearchSchema.parse({
        status: 'unavailable',
        researched_at: now(),
        target_sha256: target.source_sha256,
        findings: [],
        limitations: ['No cached research; using posting and resume.'],
        searches: 0,
        model_turns: 0,
        source_urls: [],
      });
  if (research.target_sha256 !== target.source_sha256) {
    throw new Error(
      'Research cache belongs to a different target. Rerun target --refresh-research.',
    );
  }
  return { target, resume, probe_map: probes, research };
}

export async function conduct(
  config: Config,
  modelClient: LLM,
  targetSlug: string,
  answerFn: AnswerFn,
): Promise<string> {
  const context = await loadContext(config, targetSlug);
  const sessionId = `${now().slice(0, 19).replace(/[:-]/g, '')}-${randomUUID().slice(0, 8)}`;
  const folder = path.join(config.root, 'data/interviews', sessionId);
  await mkdir(folder, { recursive: true });
  modelClient.sessionId = sessionId;
  modelClient.attemptLimits.interview = config.interviewTurns;
  const initialAttempts = modelClient.attempts.interview ?? 0;
  await saveJson(path.join(folder, 'context.json'), context);
  const meta: Session = {
    session_id: sessionId,
    target_slug: targetSlug,
    started_at: now(),
    ended_at: null,
    status: 'running',
    grading_status: 'pending',
    stages: [],
    reason: '',
    model_turns: 0,
    cost: await modelClient.costs(sessionId),
    models: { interview: config.models.interview, grader: config.models.grader },
  };
  await saveJson(path.join(folder, 'session.json'), meta);
  console.log(`Session: ${sessionId}`);
  const state = new InterviewState(config);
  const emit: EventFn = async (event) =>
    appendJson(
      path.join(folder, 'transcript.jsonl'),
      EventSchema.parse({ timestamp: now(), stage: state.stage, ...event }),
    );
  const ask: AnswerFn = async (text) => {
    const answer = await answerFn(text);
    if (!answer.trim() || answer.length > config.maxAnswerChars) {
      throw new CandidateStopped();
    }
    return answer;
  };
  const tools = [
    tool(
      'ask_question',
      'Ask one main question in the current stage and wait for an answer.',
      AskQuestionSchema,
    ),
    tool(
      'ask_followup',
      'Probe a vague or incomplete answer to the most recent main question.',
      AskFollowupSchema,
    ),
    tool(
      'advance_stage',
      'Advance after at least one main question in the current stage.',
      ReasonSchema,
    ),
    tool('end_interview', 'End after all three stages have been covered.', ReasonSchema),
  ];
  const messages: Message[] = [
    {
      role: 'system',
      content: await loadSystemPrompt('interviewer', {
        stages: stages.join(', '),
        mainPerStage: config.mainPerStage,
        mainPerSession: config.mainPerSession,
        followups: config.followups,
        interviewTurns: config.interviewTurns,
      }),
    },
    { role: 'user', content: JSON.stringify(context) },
  ];
  await emit({ role: 'system', kind: 'start', text: 'Interview started', qid: null });
  let rejected = 0;
  try {
    for (let turn = 0; turn < config.interviewTurns; turn++) {
      const message = await modelClient.chat('interview', messages, {
        tools,
        tool_choice: 'required',
      });
      messages.push(message);
      const calls = message.tool_calls ?? [];
      if (!calls.length) {
        rejected++;
        debugLog(config, 'tool-result', {
          timestamp: now(),
          phase: 'interview',
          sessionId,
          turn: turn + 1,
          status: 'rejected',
          reason: 'Expected one tool call, received conversational output.',
          rejected,
          state: state.snapshot(),
        });
        await emit({
          role: 'system',
          kind: 'rejected',
          text: 'Expected one tool call, received conversational output.',
          qid: null,
        });
        messages.push({ role: 'user', content: 'Use exactly one interview tool.' });
      }
      for (const call of calls) {
        const name = call.function.name;
        const startedAt = Date.now();
        const toolDetails = {
          phase: 'interview',
          sessionId,
          turn: turn + 1,
          tool: name,
          callId: call.id,
          modelRequestsRemaining: Math.max(
            0,
            config.interviewTurns - (modelClient.attempts.interview ?? initialAttempts),
          ),
        };

        debugLog(config, 'tool-call', {
          timestamp: now(),
          ...toolDetails,
          argumentChars: call.function.arguments.length,
          state: state.snapshot(),
        });

        await emit({
          role: 'assistant',
          kind: 'tool_call',
          text: JSON.stringify({ name, arguments: call.function.arguments }),
          qid: state.questions.at(-1)?.qid ?? null,
          tool_call_id: call.id,
        });
        let result: unknown;
        let status = 'completed';
        let failureReason: string | undefined;
        try {
          if (calls.length !== 1) {
            throw new Error('Use exactly one tool per turn; no batch actions were executed.');
          }
          result = await state.act(name, JSON.parse(call.function.arguments) as unknown, ask, emit);
          rejected = 0;
        } catch (error) {
          if (error instanceof CandidateStopped) {
            debugLog(config, 'tool-result', {
              timestamp: now(),
              ...toolDetails,
              status: 'stopped',
              elapsedMs: Date.now() - startedAt,
              reason: error.message,
              state: state.snapshot(),
            });
            await emit({
              role: 'tool',
              kind: 'tool_result',
              text: JSON.stringify({ error: error.message }),
              qid: state.questions.at(-1)?.qid ?? null,
              tool_call_id: call.id,
            });
            throw error;
          }
          rejected++;
          const reason =
            error instanceof z.ZodError
              ? 'Invalid tool arguments. Check tool schema.'
              : error instanceof SyntaxError
                ? 'Invalid JSON tool arguments.'
                : error instanceof Error
                  ? error.message
                  : 'Invalid action.';
          status = 'rejected';
          failureReason = reason;
          result = { error: reason, state: state.snapshot() };
        }

        const summary = result as { qid?: string; followup_id?: string; answer?: string };

        debugLog(config, 'tool-result', {
          timestamp: now(),
          ...toolDetails,
          status,
          elapsedMs: Date.now() - startedAt,
          qid: summary.qid,
          followupId: summary.followup_id,
          answerChars: summary.answer?.length,
          reason: failureReason,
          rejected,
          state: state.snapshot(),
        });

        await emit({
          role: 'tool',
          kind: 'tool_result',
          text: JSON.stringify(result),
          qid: state.questions.at(-1)?.qid ?? null,
          tool_call_id: call.id,
        });
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      }
      if (state.ended) {
        break;
      }
      if (rejected >= 3) {
        state.reason = 'Stopped after three consecutive rejected actions.';
        break;
      }
    }
    state.reason ||= 'Interview model-request limit reached.';
    meta.status = state.ended ? 'completed' : 'incomplete';
  } catch (error) {
    meta.status = error instanceof CandidateStopped ? 'stopped' : 'failed';
    state.reason =
      error instanceof Error && !(error instanceof z.ZodError)
        ? error.message
        : 'Interview failed; transcript preserved.';
    console.error(`[interview] ${state.reason}`);
  } finally {
    await emit({ role: 'system', kind: 'session_status', text: state.reason, qid: null });
    Object.assign(meta, {
      ended_at: now(),
      reason: state.reason,
      model_turns: (modelClient.attempts.interview ?? initialAttempts) - initialAttempts,
      stages: stages.filter((s) => state.counts[s]),
      cost: await modelClient.costs(sessionId),
    });
    await saveJson(path.join(folder, 'session.json'), meta);
  }
  return sessionId;
}
