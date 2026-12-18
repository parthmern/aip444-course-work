import path from 'node:path';
import type { Config } from './config.js';
import {
  exchangesFrom,
  SavedScorecardSchema,
  validateGrades,
  type Exchange,
  type QuoteValidation,
} from './grading.js';
import { ContextSchema, SessionSchema } from './interview.js';
import { reportStyles } from './report-styles.js';
import {
  dimensions,
  EventSchema,
  type ProbeMap,
  type Scorecard,
  type TranscriptEvent,
} from './schemas.js';
import { loadSchema, readJsonl, safeSlug, writeText } from './storage.js';

type ExchangeGrade = Scorecard['exchanges'][number];

// generated using agent 
export function escapeHtml(value: unknown): string {
  const replacements: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };

  return String(value).replace(/[&<>"']/g, (character) => replacements[character]!);
}

function renderMetrics(scorecard: Scorecard): string {
  const metrics: string[] = [];

  for (const dimension of dimensions) {
    const scores = scorecard.exchanges
      .map((exchange) => exchange.scores[dimension])
      .filter((score): score is number => score !== null);

    let average = 'N/A';

    if (scores.length > 0) {
      const total = scores.reduce((sum, score) => sum + score, 0);
      average = `${(total / scores.length).toFixed(2)}/5`;
    }

    const dimensionLabel = dimension.replaceAll('_', ' ');
    const exchangeLabel = scores.length === 1 ? 'exchange' : 'exchanges';

    metrics.push(`
      <div class="metric">
        <span>${escapeHtml(dimensionLabel)}</span>
        <strong>${average}</strong>
        <span>${scores.length} scored ${exchangeLabel}</span>
      </div>
    `);
  }

  return metrics.join('\n');
}

function renderPractice(scorecard: Scorecard): string {
  const practiceItems = scorecard.practice_items
    .map((item) => `<li>${escapeHtml(item)}</li>`)
    .join('\n');

  return `
    <section class="card practice">
      <h2>What to practice</h2>
      <p><strong>Top strength:</strong> ${escapeHtml(scorecard.top_strength)}</p>
      <p><strong>Top weakness:</strong> ${escapeHtml(scorecard.top_weakness)}</p>
      <ol>${practiceItems}</ol>
    </section>
  `;
}

function renderTranscriptEvent(event: TranscriptEvent): string {
  if (event.kind === 'answer') {
    return `<div class="answer"><strong>Candidate:</strong> ${escapeHtml(event.text)}</div>`;
  }

  const label = event.kind === 'question' ? 'Main question' : 'Follow-up';
  return `<p><strong>${label}:</strong> ${escapeHtml(event.text)}</p>`;
}

function renderScores(grade: ExchangeGrade): string {
  const rows = dimensions.map((dimension) => {
    const label = dimension.replaceAll('_', ' ');
    const score = grade.scores[dimension];
    const scoreLabel = score === null ? 'N/A' : `${score}/5`;

    return `
      <tr>
        <th scope="row">${escapeHtml(label)}</th>
        <td>${scoreLabel}</td>
      </tr>
    `;
  });

  return `
    <table>
      <caption>One grade for this question and its follow-ups</caption>
      <tbody>${rows.join('\n')}</tbody>
    </table>
  `;
}

function renderLinkedProbes(grade: ExchangeGrade, probeMap: ProbeMap): string {
  const descriptions: string[] = [];

  for (const probeId of grade.probe_ids) {
    const probe = probeMap.probes.find((entry) => entry.id === probeId);

    if (!probe) {
      continue;
    }

    descriptions.push(`
      <p class="meta">
        Probe ${escapeHtml(probeId)}: ${escapeHtml(probe.topic)} (${escapeHtml(probe.triage)}).
        ${escapeHtml(probe.preparation)}
      </p>
    `);
  }

  return descriptions.join('\n');
}

function renderQuestionReview(
  exchange: Exchange,
  grade: ExchangeGrade | undefined,
  validation: QuoteValidation,
  probeMap: ProbeMap,
): string {
  const conversation = exchange.events.map(renderTranscriptEvent).join('\n');
  let feedback = '<p class="meta">No candidate answer; not scored.</p>';

  if (grade) {
    const quoteCheck = validation[exchange.qid]!;
    const statusClass = quoteCheck.valid ? 'badge' : 'warning';

    feedback = `
      ${renderScores(grade)}
      <blockquote>${escapeHtml(grade.evidence_quote)}</blockquote>
      <p class="${statusClass}">Evidence: ${escapeHtml(quoteCheck.status)}</p>
      <p><strong>Next step:</strong> ${escapeHtml(grade.improvement)}</p>
      ${renderLinkedProbes(grade, probeMap)}
    `;
  }

  return `
    <section class="card">
      <span class="badge">${escapeHtml(exchange.stage)} · ${escapeHtml(exchange.qid)}</span>
      ${conversation}
      ${feedback}
    </section>
  `;
}


// can be generated using agent as well.
export async function renderReport(config: Config, sessionId: string): Promise<string> {
  safeSlug(sessionId);

  const folder = path.join(config.root, 'data/interviews', sessionId);
  const session = await loadSchema(path.join(folder, 'session.json'), SessionSchema);
  const context = await loadSchema(path.join(folder, 'context.json'), ContextSchema);
  const scorecard = await loadSchema(path.join(folder, 'scorecard.json'), SavedScorecardSchema);
  const events = await readJsonl(path.join(folder, 'transcript.jsonl'), EventSchema);

  const validation = validateGrades(scorecard, events, context.probe_map);
  const posting = context.target.posting;
  const title = `${posting.title ?? 'Target role'} · ${posting.company ?? 'Company unspecified'}`;
  const costLabel = session.cost.estimated ? 'Estimated' : 'OpenRouter reported';

  const warnings: string[] = [];

  if (session.status !== 'completed') {
    warnings.push(`<p class="warning">Partial session: ${escapeHtml(session.reason)}</p>`);
  }

  if (Object.values(validation).some((quote) => !quote.valid)) {
    warnings.push(`
      <p class="warning">
        Some evidence quotes failed verification. Treat the related feedback cautiously.
      </p>
    `);
  }

  const reviews: string[] = [];

  for (const exchange of exchangesFrom(events).values()) {
    const grade = scorecard.exchanges.find((entry) => entry.qid === exchange.qid);
    reviews.push(renderQuestionReview(exchange, grade, validation, context.probe_map));
  }

  const html = `
    <!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
        <title>Interview review — ${escapeHtml(title)}</title>
        <style>${reportStyles}</style>
      </head>
      <body>
        <main>
          <header>
            <div class="eyebrow">Interview Coach / Session review</div>
            <h1>${escapeHtml(title)}</h1>
            <p>${escapeHtml(session.started_at)} · ${escapeHtml(session.status)} · ${escapeHtml(sessionId)}</p>
            <p>
              Stages: ${escapeHtml(session.stages.join(', '))}<br>
              ${costLabel} session cost including grading: $${session.cost.usd.toFixed(6)} USD
              · ${session.cost.llm_calls} LLM calls
            </p>
          </header>

          <h2>Session summary</h2>
          <div class="metrics">${renderMetrics(scorecard)}</div>
          ${warnings.join('\n')}
          ${renderPractice(scorecard)}

          <h2>Question review</h2>
          ${reviews.join('\n')}

          <footer>
            Scores support practice; they are not hiring predictions.
            N/A values are excluded from averages. Company research may be incomplete.
            Suggested practice is future work.
          </footer>
        </main>
      </body>
    </html>
  `;

  const output = path.join(config.root, `reports/interviews/${sessionId}.html`);
  await writeText(output, html.trimStart());
  return output;
}
