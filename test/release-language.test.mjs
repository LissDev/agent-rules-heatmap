import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));

test('release source and documentation contain no literal Cyrillic', () => {
  const cyrillic = /\p{Script=Cyrillic}/u;
  const textFile = /\.(?:css|html|js|jsonl?|md|mjs|ps1|py|sh|toml|ts|txt|ya?ml)$/;
  const filesWithCyrillic = [];

  function scan(path) {
    const fullPath = join(root, path);
    if (statSync(fullPath).isDirectory()) {
      for (const name of readdirSync(fullPath)) scan(`${path}/${name}`);
    } else if (textFile.test(path) && cyrillic.test(readFileSync(fullPath, 'utf8'))) {
      filesWithCyrillic.push(path);
    }
  }

  for (const path of ['.github', 'AGENTS.md', 'README.md', 'package.json', 'codex-plugin', 'demo', 'docs', 'release', 'src', 'test']) scan(path);
  assert.deepEqual(filesWithCyrillic, []);
});
