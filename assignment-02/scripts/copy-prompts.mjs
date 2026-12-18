import { copyFile, mkdir, readdir } from 'node:fs/promises';

const sourceFolder = new URL('../src/prompts/', import.meta.url);
const outputFolder = new URL('../dist/prompts/', import.meta.url);

await mkdir(outputFolder, { recursive: true });

for (const filename of await readdir(sourceFolder)) {
  if (filename.endsWith('.md')) {
    await copyFile(new URL(filename, sourceFolder), new URL(filename, outputFolder));
  }
}
