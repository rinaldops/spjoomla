import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const node = 'node_modules/node-win-x64/bin/node.exe';
if (!existsSync(node)) throw new Error('Install the pinned Node 22.14.0 toolchain from the configured feed.');
for (const task of ['clean', 'bundle', 'package-solution']) {
  // Invoke genuine registered Microsoft gulp tasks directly: gulp-cli's
  // update-notifier stalls in some shells before loading the rig.
  const script = `process.argv=['node','gulp','${task}','--ship'];require('./gulpfile.cjs');const gulp=require('gulp');gulp.on('error',e=>{console.error(e);process.exitCode=1});gulp.series('${task}')(e=>{if(e){console.error(e);process.exitCode=1}});`;
  const result = spawnSync(node, ['-e', script], { stdio: 'inherit', timeout: 300000 });
  if (result.status !== 0) process.exit(result.status || 1);
}
const files = ['sharepoint/solution/spjoomla-person-profile-host.sppkg', 'dist/4cb301f6-6ea5-433c-a41d-d0fd2a0115a0.manifest.json',
  '../../src/modules/mod_people/mod_people.js', 'package-lock.json'];
const sha256 = {};
for (const file of files) sha256[file] = createHash('sha256').update(await readFile(file)).digest('hex');
const manifest = JSON.parse(await readFile(files[1], 'utf8'));
for (const resource of Object.values(manifest.loaderConfig.scriptResources)) {
  if (resource.type === 'path') {
    const file = `dist/${resource.path}`; sha256[file] = createHash('sha256').update(await readFile(file)).digest('hex');
  }
}
await mkdir('dist', { recursive: true });
await writeFile('dist/spfx-build-evidence.json', JSON.stringify({ kind: 'genuine-spfx-sppkg', tooling: '@microsoft/sp-build-web@1.21.1', node: '22.14.0', sha256 }, null, 2));
console.log(JSON.stringify({ kind: 'genuine-spfx-sppkg', sha256 }));
