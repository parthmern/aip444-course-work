# Assignment 01: AI Code Review

A TypeScript command-line application that reviews a source file or staged Git changes and generates an HTML report.

## How it works

1. The application reads a specified file or the staged Git diff.
2. Two AI reviewers run in parallel: the **Security Auditor** checks security risks, and the **Maintainability Critic** checks code clarity, maintainability, and correctness.
3. Reviewers can use `read_file` and `ripgrep` to inspect supporting code. Their findings are returned as JSON and validated with Zod.
4. The **Lead Developer** combines the findings, checks their relevance, removes duplicates, and produces the final HTML report.

Model choices are configured in [`src/review.ts`](src/review.ts): `REVIEWER_MODEL` for the two reviewers and `JUDGE_MODEL` for the Lead Developer.

## Requirements

- Node.js 22 or later and npm.
- Git and ripgrep (`rg`) available on your `PATH`.
- An OpenRouter API key with access to the configured models.
- Run the application inside a Git repository.

## Setup

From the repository root:

```powershell
cd assignment-01
npm ci
```

Create a `.env` file inside `assignment-01`:

```dotenv
OPENROUTER_API_KEY=your_openrouter_api_key
```

The application also supports a `.env` file at the Git repository root. If both files define the key, the repository-root value takes precedence.

## Usage

Run the following commands from `assignment-01`.

### Review a file

```powershell
npm run review -- --file bad_code.ts
```

[`bad_code.ts`](bad_code.ts) is an intentionally flawed sample for demonstrating the reviewers. To review it with debug output, run `npm run eval`.

### Review staged changes

```powershell
git add src/review.ts
npm run review
```

This reviews all staged changes in the repository. Stage the files you want reviewed before running the command.

### Save to a specific file

```powershell
npm run review -- --file bad_code.ts --output sample-review.html
```

By default, reports are saved in the current directory as `review-DD-MM-YYYY-HH-mm-ss.html`. Open the generated file in a browser to read the findings and suggested fixes.

### Debug output and help

```powershell
npm run review -- --file bad_code.ts --debug
npm run review -- --help
```

`--debug` displays reviewer activity, tool calls, findings, and token usage.

## Build and install

Check types and compile the application:

```powershell
npm run check-types
npm run build
```

To use the compiled CLI, copy the prompt files into `dist/prompts`:

```powershell
New-Item -ItemType Directory -Force dist/prompts | Out-Null
Copy-Item src/prompts/*.md dist/prompts/
node dist/review.js --file bad_code.ts
```

After building and copying the prompts, you can optionally install the `review` command globally:

```powershell
npm install -g .
review --file bad_code.ts
```
