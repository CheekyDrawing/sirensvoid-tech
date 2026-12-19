import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const ts=createRequire(import.meta.url)('typescript');
async function collect(dir){const files=[];for(const entry of await readdir(dir,{withFileTypes:true})){if(['node_modules','.git','data','runtime','outputs','__pycache__'].includes(entry.name))continue;const f=path.join(dir,entry.name);if(entry.isDirectory())files.push(...await collect(f));else if(/\.(?:mjs|cjs|js|ts|tsx)$/.test(entry.name))files.push(f);}return files;}
const files=await collect(root);let failures=0;const unresolved=[];
for(const file of files){
 const relative=path.relative(root,file).replaceAll(path.sep,'/'),text=await readFile(file,'utf8');
 if(/\.tsx?$/.test(file)){
  const result=ts.transpileModule(text,{fileName:file,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}});
  const errors=(result.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error);
  if(errors.length){console.error(relative,ts.formatDiagnosticsWithColorAndContext(errors,{getCurrentDirectory:()=>root,getCanonicalFileName:f=>f,getNewLine:()=> '\n'}));failures+=errors.length;}
 }else{const result=spawnSync(process.execPath,['--check',file],{encoding:'utf8'});if(result.status!==0){console.error(result.stderr||result.error?.message);failures++;}}
 for(const match of text.matchAll(/(?:from\s+|import\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g)){
  const base=path.resolve(path.dirname(file),match[1]);
  if(!['','.ts','.tsx','.js','.mjs','/index.ts'].some(ext=>existsSync(base+ext))){if(relative.startsWith('archives/'))unresolved.push({file:relative,import:match[1]});else{console.error(relative+': missing import '+match[1]);failures++;}}
 }
}
if(failures)process.exitCode=1;else console.log('Syntax checked '+files.length+' JavaScript/TypeScript files. Historical archives have '+unresolved.length+' unresolved relative imports; these remain documented recovery work. No application was started.');
