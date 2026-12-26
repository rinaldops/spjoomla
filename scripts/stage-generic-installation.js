import { readFile, writeFile, mkdir, lstat, mkdtemp } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { stageRelease } from './stage-release.js';
import { packagePath } from '../src/libraries/spjoomla/application/package-path.js';

const PROJECT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
/** Offline copyable SharePoint package: no provisioning or page publication. */
export async function stageGenericInstallation({version,output,sharedSpmiddle}={}) {
  if(typeof output!=='string'||!output.startsWith('tmp/'))throw Error('New tmp output required');
  packagePath(output);
  const root=resolve(PROJECT,output);
  if(!root.startsWith(resolve(PROJECT,'tmp')+'/')&&!root.startsWith(resolve(PROJECT,'tmp')+'\\'))throw Error('Output escapes tmp');
  const noLinks=async path=>{for(let p=resolve(path);;p=dirname(p)){try{if((await lstat(p)).isSymbolicLink())throw Error('Linked output refused');}catch(e){if(e.code!=='ENOENT')throw e;}if(p===dirname(p))break;}};
  await noLinks(root);
  try{await lstat(root);throw Error('Existing output refused');}catch(e){if(e.code!=='ENOENT')throw e;}
  await mkdir(resolve(PROJECT,'tmp'),{recursive:true});
  const internal=await mkdtemp(resolve(PROJECT,'tmp/generic-installation-stage-'));
  const staged=stageRelease({version,output:resolve(internal,'payload'),target:'all',...(sharedSpmiddle?{sharedSpmiddle}:{})});
  const manifest=staged.manifest;
  const payloads=new Map(await Promise.all(manifest.files.map(async f=>[f.path,await readFile(resolve(staged.output,f.path))])));
  // Com o SPMIDDLE compartilhado, os imports literais do host apontam para a
  // release irmã em SiteAssets/spmiddle/releases/<versão>/packages.
  const sharedHostFiles=new Set();
  const shareSpmiddle=(name,bytes,expected)=>{
    if(!sharedSpmiddle)return bytes;
    const base=`spmiddle/releases/${sharedSpmiddle.version}/packages/`;
    let text=bytes.toString('utf8'),count=0;
    text=text.replace(/\.\.\/libraries\/vendor\/spmiddle\/([^'"]+)/g,(_,path)=>{count++;sharedHostFiles.add(path);return `../../../../${base}${path}`;});
    text=text.replace(/path: 'libraries\/vendor\/spmiddle\/([^']+)'/g,(_,path)=>`path: '../../../${base}${path}'`);
    text=text.replace('(SPMIDDLE está vendorizado no ZIP)',`(o SPMIDDLE ${sharedSpmiddle.version} deve estar em SiteAssets/spmiddle/releases/${sharedSpmiddle.version})`);
    text=text.replace('incluindo o SPMIDDLE vendorizado. Copie o ZIP genérico completo para a mesma pasta de release, incluindo libraries/vendor/spmiddle; não é necessária uma instalação separada em SiteAssets/spmiddle.',`incluindo o SPMIDDLE compartilhado. Copie o ZIP completo, que traz as pastas spmiddle e spjoomla, para SiteAssets, mantendo SiteAssets/spmiddle/releases/${sharedSpmiddle.version}.`);
    if(count!==expected||/vendor\/spmiddle|vendorizado/.test(text))throw Error(`Host com imports do SPMIDDLE inesperados: ${name}`);
    return Buffer.from(text,'utf8');
  };
  const hostBytes=shareSpmiddle('host.js',await readFile(resolve(PROJECT,'host-adapters/modern-script-editor/host.js')),7);
  if(hostBytes.toString('utf8').split('/* SPJOOMLA_CONFIG */ null').length!==2)throw Error('One generic host configuration marker required');
  const files=new Map([
    ['host/host.js',hostBytes],
    ['host/installation-context.js',await readFile(resolve(PROJECT,'host-adapters/modern-script-editor/installation-context.js'))],
    ['host/installation-preflight.js',shareSpmiddle('installation-preflight.js',await readFile(resolve(PROJECT,'host-adapters/modern-script-editor/installation-preflight.js')),3)],
    ['host/mse-layout.js',await readFile(resolve(PROJECT,'host-adapters/modern-script-editor/mse-layout.js'))],
    ['host/roots-window.js',await readFile(resolve(PROJECT,'host-adapters/modern-script-editor/roots-window.js'))],
    ['host/loader.js',await readFile(resolve(PROJECT,'host-adapters/modern-script-editor/loader.js'))],
    ...await Promise.all(['layout.js','layout.css','spmiddle-mse-host.js'].map(async name=>[`host/spmiddle-layout/${name}`,await readFile(resolve(PROJECT,'../SPMIDDLE/host-adapters/modern-script-editor',name))])),
    ['host/admin.scoped.css',Buffer.from('@scope ([data-spjoomla-admin-root]) {\n'+(await readFile(resolve(PROJECT,'src/media/templates/administrator/atum/css/template.css'),'utf8')).replace(/^(:root|body)\s*\{/gm,':scope{')+'\n}\n')],
    ['host/public-snippet.html',await readFile(resolve(PROJECT,'host-adapters/modern-script-editor/public-installation-snippet.html'))],
    ['host/administrator-snippet.html',await readFile(resolve(PROJECT,'host-adapters/modern-script-editor/administrator-installation-snippet.html'))],
    ['installation-entrypoints.json',Buffer.from(JSON.stringify({
      format:'spjoomla-host-installation-v1',version,
      layout:'<web>/SiteAssets/spjoomla/releases/<version>',
      bootstrap:'host/loader.js',publicSnippet:'host/public-snippet.html',administratorSnippet:'host/administrator-snippet.html',
      configuration:'<web>/SiteAssets/spjoomla/installation.json',
      initialTemplates:{site:'cassiopeia',administrator:'atum'},
      mseLayout:{default:'FullBleed',attribute:'data-spmiddle-layout',values:['Contained','FullBleed'],css:'host/spmiddle-layout/layout.css',host:'host/spmiddle-layout/spmiddle-mse-host.js'},
      infrastructureCreated:false,sampleDataAutomatic:false,extensionsAutomatic:false,
      publicationApproved:false
    },null,2)+'\n')]
  ]);
  for(const[path,bytes]of files){if(payloads.has(path))throw Error('Duplicate host payload');payloads.set(path,bytes);}
  // Fail closed on each literal local host import before materializing the
  // final package. Dynamic extension import gates remain the CMS contracts.
  for(const[path,bytes]of files){if(!path.endsWith('.js'))continue;for(const match of bytes.toString('utf8').matchAll(/(?:from\s*|import\s*\(\s*)['"]([^'"]+)['"]/g)){
    const specifier=match[1];if(!specifier.startsWith('.'))throw Error('Nonlocal generic host import');
    const target=resolve(dirname(resolve(root,path)),specifier),relative=target.slice(root.length+1).replaceAll('\\','/');
    const sharedBase=sharedSpmiddle?resolve(root,'../../../spmiddle/releases',sharedSpmiddle.version,'packages'):null;
    if(sharedBase&&(target.startsWith(sharedBase+'/')||target.startsWith(sharedBase+'\\'))){
      const shared=target.slice(sharedBase.length+1).replaceAll('\\','/');
      if(!/^[^/]+\/src\/[^/]+\.js$/.test(shared)||!sharedHostFiles.has(shared)&&!manifest.externalDependencies.spmiddle.files.includes(`packages/${shared}`))throw Error('Generic host SPMIDDLE import not declared');
      try{if(!(await lstat(resolve(PROJECT,'../SPMIDDLE/packages',shared))).isFile())throw Error('not a file');}catch{throw Error('Generic host SPMIDDLE import not found in SPMIDDLE packages');}
      continue;
    }
    if(!target.startsWith(root+'/')&&!target.startsWith(root+'\\')||!payloads.has(relative))throw Error('Generic host import not inventoried');
  }}
  // Stylesheets/editor bases are not module imports, but are equally required
  // by the copied host. Directory bases must have an inventoried payload.
  for(const match of hostBytes.toString('utf8').matchAll(/new URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g)){
    const target=resolve(root,'host',match[1]);
    const path=target===root?'':target.slice(root.length+1).replaceAll('\\','/');
    if(target!==root&&!target.startsWith(root+'/')&&!target.startsWith(root+'\\')||path&&!payloads.has(path)&&![...payloads.keys()].some(file=>file.startsWith(path.replace(/\/$/,'')+'/')))throw Error('Generic host resource not inventoried');
  }
  const finalManifest={...manifest,...(sharedSpmiddle?{externalDependencies:{spmiddle:{...manifest.externalDependencies.spmiddle,files:[...new Set([...manifest.externalDependencies.spmiddle.files,...[...sharedHostFiles].map(path=>`packages/${path}`)])].sort()}}}:{}),files:[...payloads].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,bytes])=>({path,bytes:bytes.length,sha256:sha(bytes)}))};
  await noLinks(root);await mkdir(dirname(root),{recursive:true});await mkdir(root);
  for(const[path,bytes]of [...payloads,['manifest.json',Buffer.from(JSON.stringify(finalManifest,null,2)+'\n')]]){await mkdir(dirname(resolve(root,path)),{recursive:true});await noLinks(dirname(resolve(root,path)));await writeFile(resolve(root,path),bytes,{flag:'wx'});}
  return {...staged,output:root,manifest:finalManifest};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{const args=process.argv.slice(2);if(args.length!==4||args[0]!=='--version'||args[2]!=='--output')throw Error('Use --version X.Y.Z --output tmp/<new>');const result=await stageGenericInstallation({version:args[1],output:args[3]});console.log(`Generic copied installation: ${result.manifest.files.length} payloads; no tenant writes.`);}catch(error){console.error(error.message);process.exitCode=1;}
}
