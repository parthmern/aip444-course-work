import { z } from 'zod';

const strings = z.array(z.string());

const nullableText = z.string().nullable();

export const SalarySchema = z
  .object({
    minimum: z.number().nullable(),
    maximum: z.number().nullable(),
    currency: nullableText,
    period: nullableText,
    source_text: z.string(),
  })
  .strict();

export const PostingSchema = z
  .object({
    title: nullableText,
    company: nullableText,
    location: nullableText,
    remote_status: z.enum(['remote', 'hybrid', 'onsite', 'unspecified']),
    required_skills: strings,
    preferred_skills: strings,
    experience_level: nullableText,
    education: strings,
    salary: SalarySchema.nullable(),
    responsibilities: strings,
    interview_process: strings,
    technical_assessments: strings,
    competencies: strings,
  })
  .strict();

export const PostingFileSchema = z
  .object({
    slug: z.string(),
    source_sha256: z.string(),
    extraction_version: z.string(),
    extracted_at: z.string(),
    raw_text: z.string(),
    posting: PostingSchema,
  })
  .strict();

const FrequencySchema = z.object({ item: z.string(), posting_ids: strings }).strict();

export const MarketSchema = z
  .object({
    posting_ids: strings,
    skills: z.array(FrequencySchema),
    experience: z.array(FrequencySchema),
    education: z.array(FrequencySchema),
    responsibilities: z.array(FrequencySchema),
    competencies: z.array(FrequencySchema),
    comparable_salaries: z.array(
      z
        .object({
          currency: z.string(),
          period: z.string(),
          posting_ids: strings,
          summary: z.string(),
        })
        .strict(),
    ),
    summary: z.string(),
    limitations: strings,
  })
  .strict();

export const ResumeSchema = z
  .object({
    skills: strings,
    experience: z.array(
      z
        .object({
          organization: nullableText,
          role: nullableText,
          dates: nullableText,
          responsibilities: strings,
          achievements: strings,
          technologies: strings,
        })
        .strict(),
    ),
    education: strings,
    certifications_training: strings,
    projects: z.array(
      z
        .object({
          name: z.string(),
          description: nullableText,
          technologies: strings,
          responsibilities: strings,
          achievements: strings,
        })
        .strict(),
    ),
    accomplishments: strings,
  })
  .strict();

export const ProbeMapSchema = z
  .object({
    strengths: z.array(
      z
        .object({
          id: z.string(),
          qualification: z.string(),
          resume_evidence: z.string(),
          market_posting_ids: strings,
          story_prompt: z.string(),
        })
        .strict(),
    ),
    probes: z.array(
      z
        .object({
          id: z.string(),
          topic: z.string(),
          question: z.string(),
          resume_evidence: nullableText,
          market_evidence: z.string(),
          preparation: z.string(),
          triage: z.enum(['Talking point', 'Needs work first']),
          suggested_future_work: z.boolean(),
        })
        .strict(),
    ),
    unique_value: z.array(z.object({ value: z.string(), resume_evidence: z.string() }).strict()),
    honesty_note: z.string(),
  })
  .strict();

const FindingSchema = z
  .object({
    topic: z.string(),
    finding: z.string(),
    source_url: z.string(),
    source_type: z.enum(['company statement', 'third-party report']),
    uncertainty: z.string(),
  })
  .strict();

export const ResearchDraftSchema = z
  .object({ findings: z.array(FindingSchema), limitations: strings })
  .strict();

export const ResearchSchema = ResearchDraftSchema.extend({
  status: z.enum(['available', 'partial', 'unavailable']),
  researched_at: z.string(),
  target_sha256: z.string(),
  searches: z.number().int().nonnegative(),
  model_turns: z.number().int().nonnegative(),
  source_urls: strings,
}).strict();

export const dimensions = [
  'specificity',
  'structure',
  'technical_accuracy',
  'relevance',
  'evidence',
] as const;

const score = z.number().int().min(1).max(5);

export const ScorecardSchema = z
  .object({
    exchanges: z.array(
      z
        .object({
          qid: z.string(),
          scores: z
            .object({
              specificity: score,
              structure: score,
              technical_accuracy: score.nullable(),
              relevance: score,
              evidence: score,
            })
            .strict(),
          evidence_quote: z.string().min(1),
          improvement: z.string(),
          probe_ids: strings,
        })
        .strict(),
    ),
    top_strength: z.string(),
    top_weakness: z.string(),
    practice_items: strings.min(2).max(3),
  })
  .strict();

export const AskQuestionSchema = z
  .object({ stage: z.string(), text: z.string().min(1).max(2000) })
  .strict();

export const AskFollowupSchema = z
  .object({ qid: z.string(), text: z.string().min(1).max(2000) })
  .strict();

export const ReasonSchema = z.object({ reason: z.string().min(1).max(1000) }).strict();

export const SearchSchema = z.object({ query: z.string().min(3).max(250) }).strict();

export const EventSchema = z
  .object({
    timestamp: z.string(),
    role: z.enum(['system', 'assistant', 'interviewer', 'candidate', 'tool']),
    stage: z.string(),
    qid: z.string().nullable(),
    text: z.string(),
    kind: z.string(),
    event_id: z.string().optional(),
    parent_qid: z.string().optional(),
    tool_call_id: z.string().optional(),
  })
  .strict();

export type Posting = z.infer<typeof PostingSchema>;

export type PostingFile = z.infer<typeof PostingFileSchema>;

export type Market = z.infer<typeof MarketSchema>;

export type Resume = z.infer<typeof ResumeSchema>;

export type ProbeMap = z.infer<typeof ProbeMapSchema>;

export type Research = z.infer<typeof ResearchSchema>;

export type Scorecard = z.infer<typeof ScorecardSchema>;

export type TranscriptEvent = z.infer<typeof EventSchema>;
