interface ReviewInput {
  mode: 'FILE_MODE_SELECTED' | 'GIT_MODE_SELECTED';
  filePath?: string;
  content: string;
}

interface Finding {
  path: string;
  line: number | null;
  severity: string;
  category: string;
  issue: string;
}

interface ReviewerReport {
  reviewer: string;
  findings: readonly Finding[];
}

export function formatReviewerInput(input: ReviewInput): string {
  return JSON.stringify({
    review_mode: input.mode,
    file_path: input.filePath ?? null,
    source: input.content,
  });
}

export function formatJudgeInput(input: ReviewInput, reports: readonly ReviewerReport[]): string {
  return JSON.stringify({
    review_mode: input.mode,
    file_path: input.filePath ?? null,
    source: input.content,
    reviewer_reports: reports.map(({ reviewer, findings }) => ({
      reviewer,
      findings,
    })),
  });
}
