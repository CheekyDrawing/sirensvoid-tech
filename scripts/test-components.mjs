import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
async function collect(dir){const files=[];for(const entry of await readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())files.push(...await collect(file));else if(/\.test\.(?:mjs|ts|cjs)$/.test(entry.name))files.push(file);}return files;}
const result=spawnSync(process.execPath,['--experimental-strip-types','--test',...await collect(path.join(root,'components'))],{cwd:root,stdio:'inherit'});
if(result.error)throw result.error;
process.exitCode=result.status??1;
