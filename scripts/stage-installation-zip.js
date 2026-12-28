#!/usr/bin/env node
/*
 * Gera um unico arquivo .zip pronto para enviar a SiteAssets e extrair,
 * cobrindo o fluxo completo de instalacao inicial sem exigir que o usuario
 * execute scripts, crie pastas manualmente ou identifique qual arquivo vai
 * em qual lugar: node scripts/stage-installation-zip.js --version X.Y.Z
 *   [--output dist/<novo>.zip] [--with-spmiddle <SPMIDDLE>/dist/X.Y.Z]
 * (--with-spmiddle acrescenta a distribuicao completa do SPMIDDLE em
 * spmiddle/releases/<versao>/, pasta irma de spjoomla, para outras aplicacoes)
 *
 * Reaproveita stageGenericInstallation() (mesmo pacote testado por
 * tests/generic-installation-package.test.js: nucleo + painel + MSE host +
 * adaptador oficial SPMIDDLE, sem Videoteca/Forum nem config/dados
 * corporativos) e apenas reorganiza a saida dentro da hierarquia definitiva
 * SiteAssets/spjoomla/releases/<versao>/, adicionando um .txt na raiz do
 * zip com os dois snippets prontos (publico/administrativo) ja preenchidos
 * com o bootstrap estavel -- o unico texto que o usuario realmente precisa
 * copiar e colar no Modern Script Editor.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageGenericInstallation } from './stage-generic-installation.js';
import { buildZip } from './zip-writer.js';
import { writeFileSync, mkdirSync, existsSync, lstatSync } from 'node:fs';

const PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function readme(version, { spmiddleVersion } = {}) {
  const folders = spmiddleVersion
    ? `1. Disponibilize as pastas spjoomla e spmiddle dentro de SiteAssets no web
   de destino. Se houver a acao "Extrair" na biblioteca, extraia o ZIP em
   SiteAssets. Caso contrario, extraia localmente e envie as duas pastas.
   A pasta spmiddle (releases/${spmiddleVersion}) e o SPMIDDLE completo, compartilhado pelo
   SPJOOMLA e por outras aplicacoes do site. O SPJOOMLA importa os modulos dela
   (SiteAssets/spmiddle/releases/${spmiddleVersion}/packages); por isso ela deve ser extraida
   junto com spjoomla e nao deve ser editada nem removida.`
    : `1. Disponibilize a pasta spjoomla dentro de SiteAssets no web de destino.
   Se houver a acao "Extrair" na biblioteca, extraia o ZIP em SiteAssets.
   Caso contrario, extraia localmente e envie a pasta spjoomla inteira.`;
  return `SPJOOMLA ${version} -- pacote pronto para instalacao
=======================================================

O QUE FAZER COM ESTE ARQUIVO
-----------------------------
${folders}
2. Em duas paginas na raiz da biblioteca SitePages desse mesmo web, use
   um Modern Script Editor por pagina. Cole os blocos publico e administrativo
   do arquivo CODIGO-PARA-COLAR-NAS-PAGINAS.txt (cada pagina tem a opcao COM
   FullBleed e a opcao SEM FullBleed/Contained; cole apenas uma) e publique as paginas.
3. Abra a pagina administrativa com um usuario autorizado a criar listas.
   Confirme a instalacao somente quando o preflight mostrar que ela esta
   pronta. Informe o nome do site conforme a tela e confirme uma vez.
4. Confira o estado instalado no painel e depois abra a pagina publica.
   Se o instalador indicar bloqueio, progresso parcial ou outra instalacao,
   consulte o guia de recuperacao antes de alterar configuracoes ou listas.

O ZIP inclui spjoomla/bootstrap.js (entrada estavel) e spjoomla/.version
(texto ${version}). O bootstrap le .version sem cache e carrega primeiro
spjoomla/releases/${version}/host/spmiddle-layout/layout.css e depois
spjoomla/releases/${version}/host/loader.js. Os snippets nao fixam a release.
Para atualizar, envie e confira a nova release completa antes de alterar
.version; preserve bootstrap.js e a configuracao operacional existentes.
Para rollback, restaure em .version a versao anterior ainda disponivel e
recarregue as paginas. Falhas de leitura/versao/assets exibem erro, sem fallback.

${spmiddleVersion ? `O SPJoomla importa o SPMIDDLE da pasta compartilhada
SiteAssets/spmiddle/releases/${spmiddleVersion}; as outras aplicacoes do site podem usar a mesma pasta.` : `O SPJoomla inclui as dependencias do SPMIDDLE que usa. Uma distribuicao
independente do SPMIDDLE pode ser reutilizada pelas aplicacoes que a consomem.`}
O SPJoomla generico pode ser instalado e aberto sem extensoes de aplicacao.

Guia completo: docs/INSTALACAO.md#instalação-inicial-em-um-web-sharepoint
no repositorio do SPJoomla (https://github.com/rinaldops/spjoomla).

O QUE NAO FAZER
----------------
- Nao abra nem edite nenhum arquivo dentro da pasta "spjoomla/releases/${version}/"${spmiddleVersion ? ` nem da pasta "spmiddle/releases/${spmiddleVersion}/"` : ''}
  depois de extrair: essa pasta e uma versao imutavel. Para corrigir algo,
  gere e envie um novo .zip com um numero de versao diferente.
- Nao e necessario ter Node.js, git ou qualquer ferramenta de linha de
  comando instalada na maquina de quem vai extrair o zip no SharePoint --
  tudo o que esse zip contem e HTML/CSS/JavaScript estatico, pronto para
  rodar direto no navegador.
`;
}

export function instructionsTxt({ version }) {
  const snippet = (instance, marker, layout) => `<div data-spmiddle-host data-spmiddle-instance="${instance}" data-spmiddle-layout="${layout}">
  <div ${marker}></div>
</div>
<script src="../SiteAssets/spjoomla/bootstrap.js"></script>`;
  const block = (title, text) => `--------------------------------------------------------------------\n${title}\n--------------------------------------------------------------------\n${text}`;
  return `CODIGO PARA COLAR NAS PAGINAS DO SHAREPOINT -- SPJOOMLA ${version}
====================================================================

Para paginas criadas diretamente na biblioteca SitePages, cole sem editar.
Os caminhos relativos apontam para SiteAssets do mesmo web, inclusive no
site raiz, em /sites, em /teams e em subsites.

O snippet e estavel: bootstrap.js le SiteAssets/spjoomla/.version (texto
SemVer, sem caminhos), sem cache, e carrega CSS antes do loader dessa release.
Este pacote aponta inicialmente para ${version}. Nao acrescente link CSS nem
script de loader ao snippet. Falhas sao exibidas como alerta, sem fallback.

Se as paginas estiverem em subpastas, substitua todas as ocorrencias de
"../SiteAssets" pelo caminho server-relative da biblioteca SiteAssets do
web de destino. Por exemplo, use /teams/Equipe/Subsite/SiteAssets ou
/SiteAssets na raiz. Preserve o restante de cada caminho.

Em cada pagina, adicione a webpart "Editor de scripts moderno" (Modern
Script Editor) e cole o codigo correspondente dentro dela.

COMO ESCOLHER O LAYOUT (FullBleed ou Contained)
-----------------------------------------------
Cada pagina tem DUAS versoes de codigo abaixo. Elas so diferem no atributo
data-spmiddle-layout do bloco <div data-spmiddle-host ...>:

  FullBleed  A aplicacao usa a largura total da area de conteudo da pagina,
             de borda a borda, sem as margens laterais do SharePoint.
  Contained  A aplicacao fica dentro da largura da coluna da propria webpart,
             como qualquer outra webpart da pagina.

Use as opcoes A (FullBleed) ou B (Contained) conforme o aspecto desejado.
Cada pagina e independente: a publica pode usar FullBleed e a administrativa
Contained, ou o contrario. Para trocar depois, edite a webpart, altere SOMENTE
o valor de data-spmiddle-layout (FullBleed <-> Contained), salve e republique
a pagina. Nenhum outro trecho do codigo muda e nada precisa ser reinstalado.

Dica para o FullBleed: coloque a webpart sozinha em uma secao de uma coluna.
O FullBleed estende o bloco ate as bordas da area de conteudo da pagina; em
uma secao com varias colunas, ele passaria por cima das colunas vizinhas.
Esse comportamento foi verificado apenas em testes offline, nao em um
SharePoint real; se o resultado for diferente do esperado, use a opcao B.

====================================================================
PAGINA PUBLICA (a pagina que qualquer visitante vai acessar)
====================================================================

${block('1A) PAGINA PUBLICA -- COM FullBleed (largura total)', snippet('spjoomla-site', 'data-spjoomla-site', 'FullBleed'))}

${block('1B) PAGINA PUBLICA -- SEM FullBleed (Contained)', snippet('spjoomla-site', 'data-spjoomla-site', 'Contained'))}

====================================================================
PAGINA ADMINISTRATIVA
====================================================================

${block('2A) PAGINA ADMINISTRATIVA -- COM FullBleed (largura total)', snippet('spjoomla-admin', 'data-spjoomla-admin-root', 'FullBleed'))}

${block('2B) PAGINA ADMINISTRATIVA -- SEM FullBleed (Contained)', snippet('spjoomla-admin', 'data-spjoomla-admin-root', 'Contained'))}

--------------------------------------------------------------------
ATENCAO -- erro mais comum
--------------------------------------------------------------------
Os codigos da pagina publica (1A/1B) e da administrativa (2A/2B) sao
parecidos, mas NAO SAO IGUAIS: os primeiros tem "data-spjoomla-site" e os
outros "data-spjoomla-admin-root". E esse detalhe -- nao o nome do arquivo
.aspx -- que decide se a pagina vira o site publico ou o painel
administrativo. Colar o codigo errado na pagina errada resulta em uma tela
em branco ou em erro ao abrir a pagina. Cole em cada pagina UM bloco apenas
(A ou B), nunca os dois.

Depois de publicar, abra a pagina administrativa. Em uma instalacao nova,
aguarde o preflight e prossiga somente quando a tela indicar que o destino
esta pronto. Depois de confirmar, confira o painel e a pagina publica.
`;
}

// Le a distribuicao do SPMIDDLE (dist/<versao>) conferindo cada hash do
// release-manifest.json; ela vai em spmiddle/releases/<versao>/, caminho
// documentado em docs/DEPLOYMENT.md do SPMIDDLE.
async function readSpmiddleDistribution(directory) {
  const root = resolve(directory);
  const manifest = JSON.parse(await readFile(join(root, 'release-manifest.json'), 'utf8'));
  if (manifest.name !== 'spmiddle' || !/^\d+\.\d+\.\d+$/.test(manifest.version) || !Array.isArray(manifest.files) || !manifest.files.length) throw new Error('release-manifest.json do SPMIDDLE invalido.');
  const entries = [];
  for (const file of [...manifest.files, { path: 'release-manifest.json' }]) {
    if (typeof file.path !== 'string' || file.path.startsWith('/') || file.path.split('/').some(part => !part || part === '.' || part === '..' || part.includes('\\'))) throw new Error(`Caminho invalido no manifesto do SPMIDDLE: ${file.path}`);
    const data = await readFile(join(root, file.path));
    if (file.sha256 && createHash('sha256').update(data).digest('hex') !== file.sha256) throw new Error(`Hash divergente na distribuicao do SPMIDDLE: ${file.path}`);
    entries.push({ name: `spmiddle/releases/${manifest.version}/${file.path}`, data });
  }
  return { version: manifest.version, entries };
}

async function stageInstallationZip({ version, output, spmiddleDist } = {}) {
  if (typeof output !== 'string' || !output.startsWith('dist/') || !output.endsWith('.zip')) throw new Error('--output deve ser um caminho novo em dist/ terminando em .zip');
  const zipPath = resolve(PROJECT, output);
  if (!zipPath.startsWith(resolve(PROJECT, 'dist') + '/') && !zipPath.startsWith(resolve(PROJECT, 'dist') + '\\')) throw new Error('--output deve ficar dentro de dist/');
  if (existsSync(zipPath)) throw new Error('Arquivo de saida ja existe; escolha um novo caminho.');
  await mkdir(resolve(PROJECT, 'tmp'), { recursive: true });
  const stageRoot = await mkdtemp(resolve(PROJECT, 'tmp', 'installation-zip-'));
  try {
    const spmiddle = spmiddleDist ? await readSpmiddleDistribution(spmiddleDist) : null;
    const staged = await stageGenericInstallation({ version, output: relative(PROJECT, join(stageRoot, 'payload')).split('\\').join('/'), ...(spmiddle ? { sharedSpmiddle: { version: spmiddle.version } } : {}) });
    if (spmiddle) {
      // Todo arquivo do SPMIDDLE importado pelo SPJOOMLA precisa existir na distribuicao incluida.
      const available = new Set(spmiddle.entries.map(entry => entry.name.slice(`spmiddle/releases/${spmiddle.version}/`.length)));
      for (const path of staged.manifest.externalDependencies.spmiddle.files) if (!available.has(path)) throw new Error(`O SPJOOMLA importa um arquivo ausente da distribuicao do SPMIDDLE: ${path}`);
    }
    const entries = [];
    for (const file of staged.manifest.files) {
      const data = await readFile(join(staged.output, file.path));
      // Definitive hierarchy: everything the host/SharePoint needs lives
      // under spjoomla/releases/<version>/, exactly the layout the manual
      // and deploy-sharepoint.mjs already expect -- nothing extra to create.
      entries.push({ name: `spjoomla/releases/${version}/${file.path}`, data });
    }
    if (spmiddle) entries.push(...spmiddle.entries);
    entries.push({ name: 'spjoomla/bootstrap.js', data: await readFile(join(PROJECT, 'host-adapters/modern-script-editor/bootstrap.js')) });
    entries.push({ name: 'spjoomla/.version', data: Buffer.from(`${version}\n`, 'utf8') });
    entries.push({ name: 'LEIA-ME.txt', data: Buffer.from(readme(version, { spmiddleVersion: spmiddle?.version }), 'utf8') });
    entries.push({ name: 'CODIGO-PARA-COLAR-NAS-PAGINAS.txt', data: Buffer.from(instructionsTxt({ version }), 'utf8') });
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const { zip, sha256 } = buildZip(entries);
    mkdirSync(dirname(zipPath), { recursive: true });
    if (lstatSync(dirname(zipPath), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Destino do zip atraves de link nao permitido.');
    writeFileSync(zipPath, zip, { flag: 'wx' });
    return { output: zipPath, entries: entries.length, bytes: zip.length, sha256, manifest: staged.manifest };
  } finally {
    await rm(stageRoot, { recursive: true, force: true });
  }
}

export { stageInstallationZip };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const option = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
  try {
    const version = option('version');
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Uso: node scripts/stage-installation-zip.js --version X.Y.Z [--output dist/<novo>.zip]');
    const output = option('output', `dist/spjoomla-${version}.zip`);
    const result = await stageInstallationZip({ version, output, spmiddleDist: option('with-spmiddle') });
    console.log(`Pacote de instalacao pronto: ${result.output} (${result.entries} entradas, ${result.bytes} bytes, sha256 ${result.sha256}).`);
    console.log('Envie esse .zip para SiteAssets e extraia; o .txt na raiz traz os dois codigos do Modern Script Editor.');
  } catch (error) {
    console.error(`stage-installation-zip: ${error.message}`);
    process.exitCode = 1;
  }
}
