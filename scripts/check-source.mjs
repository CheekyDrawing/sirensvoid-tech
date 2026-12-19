import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function collect(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (['node_modules', '.git', 'data', 'runtime', 'outputs'].includes(entry.name)) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await collect(file));
    else if (entry.isFile() && entry.name.endsWith('.mjs')) files.push(file);
  }
  return files;
}

const files = await collect(root);
let failures = 0;
for (const file of files) {
  const checked = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (checked.status !== 0) {
    console.error(checked.stderr || checked.error?.message || 'Syntax check failed');
    failures++;
  }
  const text = await readFile(file, 'utf8');
  for (const match of text.matchAll(/(?:from\s+|import\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g)) {
    if (!existsSync(path.resolve(path.dirname(file), match[1]))) {
      console.error(`${path.relative(root, file)}: missing import ${match[1]}`);
      failures++;
    }
  }
}
if (failures) process.exitCode = 1;
else console.log(`Checked syntax and literal relative imports in ${files.length} source files. No application was started.`);
