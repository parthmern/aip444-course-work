# Asssignment 02

API keys and model choices are configured in `.env`. Spending limits, token and text limits,
research limits, and interview limits are configured in `src/constants.ts`.
`MAX_SPEND_USD` applies to the local cost ledger across commands, rather than the account balance.
Fallback token prices are estimates used when the API does not return a cost.

With `--debug`, tool logs go to stderr. Each research or interview tool call shows its
name, call ID, turn, result status, timing, and relevant remaining limits. Search logs
include the query and result counts. Interview logs summarize question IDs and answer
lengths without repeating answers or resume content. Configured API keys are redacted.
For question tools, elapsed time includes the time spent waiting for your answer.

### analyze-market command

```
npm run analyze-market -- --debug
```

1. Find PDFs in input/postings/.
2. Call extractPosting() for each PDF.
3. Skip previously extracted PDFs.
4. Save JSON files in data/postings/
```
data/postings/  
```
5. Build the market analysis once there are at least 8 distinct postings and saves at

```
/data/analysis/market-analysis.json
/reports/market-analysis.md
```

### build-profile command

```
npm run build-profile -- --debug
```

1. it needs 2 input which are

```
input/resume.pdf
data/analysis/market-analysis.json
```

2. Extract your resume -> pdf parser -> llm and generate

```
data/profile/resume.json
```

3. Compare your resume with market requirements and Sends the extracted resume and saved market analysis to the model to create a probe map ( guide to areas an interviewer may explore in your background ) and saves at

```
data/analysis/probe-map.json
reports/probe-map.md
```

### target command

```
npm run target -- input/targets/target-job.pdf --debug
```

1. extractPosting

2. researchTarget and result saved at

```
data/targets/target-job-2ff302fbf055.research.json
```

## interview command

```
npm run interview -- --target target-job-2ff302fbf055 --debug
```

1. loads the interview context
```
data/targets/target-job-2ff302fbf055.json
data/targets/target-job-2ff302fbf055.research.json
data/profile/resume.json
data/analysis/probe-map.json
```

2. The AI conducts the interview through termianl
```
data/interviews/<session-id>/transcript.jsonl
```

3. After the interview ends, gradeSession() makes a separate AI grading call and saves
```
data/interviews/<session-id>/scorecard.json
reports/interviews/<session-id>.html
```
