import { readFile } from 'node:fs/promises';

type PromptName =
  | 'safety'
  | 'posting-extraction'
  | 'market-analysis'
  | 'resume-extraction'
  | 'probe-map'
  | 'research'
  | 'interviewer'
  | 'grader';

type PromptVariables = Record<string, string | number>;

export async function loadPrompt(
  name: PromptName,
  variables: PromptVariables = {},
): Promise<string> {
  const file = new URL(`${name}.md`, import.meta.url);
  const template = await readFile(file, 'utf8');

  return template.trimEnd().replace(/\{\{(\w+)\}\}/g, (_placeholder, variable: string) => {
    const value = variables[variable];

    if (value === undefined) {
      throw new Error(`Missing variable "${variable}" in the ${name} prompt.`);
    }

    return String(value);
  });
}

export async function loadSystemPrompt(
  name: PromptName,
  variables: PromptVariables = {},
): Promise<string> {
  const [safety, instructions] = await Promise.all([
    loadPrompt('safety'),
    loadPrompt(name, variables),
  ]);

  return `${safety}\n${instructions}`;
}
