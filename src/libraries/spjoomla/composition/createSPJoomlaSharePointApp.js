/*
 * Composição real do SPJOOMLA contra o SPMIDDLE (sem mock) — Marco B.
 *
 * Esta função monta a cadeia completa:
 *
 *   schema (spmiddle-schemas.js)
 *     -> data sources (spmiddle-data-sources.js, createDataSourceRegistry)
 *       -> repositories (spmiddle-repositories.js, createMapper+createRepository)
 *         -> tradução de erro de transporte->domínio (spmiddle-error-translation.js)
 *           -> createSPMiddleAdapter (infrastructure/spmiddle-adapter.js, inalterado)
 *             -> createContentService (application/content-service.js)
 *
 * Nenhuma URL real, GUID real ou credencial é embutida aqui: tudo vem de
 * `options`, informado pelo chamador (testes locais usam um transporte fake;
 * uma futura integração remota injeta `transportFactory`/`webUrl`/`lists`
 * reais a partir de configuração operacional, nunca hardcoded). Esta função
 * não faz nenhuma requisição de rede por si só — ela só monta objetos; a
 * primeira requisição ocorre apenas quando o adapter/serviço resultante for
 * efetivamente chamado (`listArticles`, `getArticle`, etc.).
 *
 * `createApplication` (src/index.js) continua usando `createFakeAdapter()`
 * por padrão; esta composição é um caminho alternativo e aditivo, não uma
 * substituição.
 *
 * `repositories` no retorno permanece cru (sem tradução de erro): o Marco D
 * (escrita sintética, docs/ESTADO.md#gates-atuais-de-publicação-e-distribuição) depende
 * do erro original exato (`error.status`/`error.code`) para detectar
 * conflito de ETag. Só a cópia injetada no adapter (leitura) é traduzida.
 */
import { createSPJoomlaDataSources } from '../infrastructure/spmiddle-data-sources.js';
import { createSPJoomlaSPMiddleRepositories } from '../infrastructure/spmiddle-repositories.js';
import { withErrorTranslation } from '../infrastructure/spmiddle-error-translation.js';
import { createSPMiddleAdapter } from '../infrastructure/spmiddle-adapter.js';
import { createContentService } from '../application/content-service.js';
import { createConfig } from '../core/config.js';
import { createJoomlaDiscoveryService } from '../application/joomla-discovery.js';
import { createRootReplacementJournal, createMemoryInstallationStorage, createSharePointRootReplacementJournal } from '../infrastructure/installation-journal.js';
import { createExtensionRootsService } from '../application/extension-roots-service.js';

export function attachAdminRootsService({ rootsRuntime, activeUsage } = {}) {
  if (!rootsRuntime?.port || !activeUsage) return null;
  // One shared port/diary container keeps the read path from creating a
  // distinct roots policy when the admin catalogue is attached.
  rootsRuntime.service ??= createExtensionRootsService({ port: rootsRuntime.port, activeUsage, journal: rootsRuntime.journal });
  return rootsRuntime.service;
}

export function createConfiguredRootsService({ port, webUrl, activeUsage, storage: suppliedStorage, libraryPath, mutationTransportFactory, useMemoryJournal = false } = {}) {
  if (!port) return null;
  let journal;
  if (useMemoryJournal) journal = createRootReplacementJournal({ storage: suppliedStorage ?? createMemoryInstallationStorage(), webUrl });
  else if (port.transport && mutationTransportFactory && libraryPath) journal = createSharePointRootReplacementJournal({ transport: port.transport, webUrl, libraryPath, mutationTransportFactory });
  // Cross-session recovery requires durable SharePoint storage; no silent
  // session-local fallback is presented as a durable production journal.
  return createExtensionRootsService({ port, activeUsage, journal });
}

export async function reconcileRootActiveUsage({ admin, fileClientFactory, webUrl }, { before, after, evicted } = {}) {
  const rows = await admin.extensions.list();
  const active = [];
  for (const listed of rows) {
    const summary = !listed.manifestJson || !listed.etag ? await admin.extensions.get(listed.id) : listed;
    if (!summary) continue;
    let manifest;
    try { manifest = JSON.parse(summary.manifestJson ?? '{}'); } catch { throw new Error(`Registro instalado inválido para a extensão ${summary.key}.`); }
    const metadata = manifest.spJoomla;
    const previousId = metadata?.previousRevision?.manifest?.spJoomla?.rootId;
    if ((metadata?.rootId && evicted.some(root => root.id === metadata.rootId))
      || (previousId && evicted.some(root => root.id === previousId))) active.push({ summary, manifest });
  }
  if (!active.length) return { configuration: after, deferred: [] };
  if (typeof fileClientFactory !== 'function') throw new Error(`Raiz ${evicted[0].id} em uso pela extensão ${active[0].summary.key}; nenhuma raiz remanescente verificável.`);
  const roots = after.joomlaDiscoveryRoots.map(root => ({ ...root, files: fileClientFactory({ webUrl, root }) })).filter(root => root.files && typeof root.files.listFolders === 'function' && typeof root.files.downloadFile === 'function');
  const descriptors = new Map();
  for (const root of roots) {
    const discovery = createJoomlaDiscoveryService({ roots: [{ ...root, discover: true }] });
    const report = await discovery.scanReport();
    if (!report.complete) throw new Error('Inventário remanescente incompleto; uso ativo não pôde ser reconciliado.');
    for (const candidate of report.entries) {
      if (candidate.status !== 'ready') continue;
      const descriptor = await discovery.verify(candidate);
      descriptors.set(`${root.id}:${descriptor.key}`, { root, descriptor });
    }
  }
  const deferred = [], next = structuredClone({ ...after, joomlaDiscoveryRoots: after.joomlaDiscoveryRoots.map(({ files: _files, ...root }) => root) });
  for (const { summary, manifest } of active) {
    const replacements = roots.filter(root => descriptors.has(`${root.id}:${summary.key}`));
    if (replacements.length !== 1) throw new Error(`Raiz ${manifest.spJoomla.rootId} em uso pela extensão ${summary.key}; nenhuma raiz remanescente contém uma substituição inequívoca.`);
    const root = replacements[0], { descriptor } = descriptors.get(`${root.id}:${summary.key}`);
    const replacement = JSON.parse(descriptor.manifestJson), replacementMetadata = replacement.spJoomla;
    if (descriptor.type !== summary.type || replacementMetadata.identity !== manifest.spJoomla?.identity && descriptor.identity !== manifest.spJoomla?.identity
      || descriptor.version !== manifest.version || root.inventoryHash !== replacementMetadata.inventoryHash || replacementMetadata.inventoryHash !== manifest.spJoomla?.inventoryHash || replacementMetadata.fingerprint !== manifest.spJoomla?.fingerprint) throw new Error(`Raiz ${evicted[0].id} em uso pela extensão ${summary.key}; nenhuma raiz remanescente contém a mesma revisão aprovada da extensão ${summary.key}.`);
    if (evicted.some(item => item.id === manifest.spJoomla.previousRevision?.manifest?.spJoomla?.rootId)) throw new Error(`Raiz ${evicted[0].id} em uso pela extensão ${summary.key} como revisão de rollback; nenhuma raiz remanescente redunda esse histórico.`);
    replacement.spJoomla = {
      ...replacement.spJoomla, rootId: root.id, inventoryHash: root.inventoryHash,
      fingerprint: replacementMetadata.fingerprint, manifestPath: replacementMetadata.manifestPath ?? replacement.spJoomla?.manifestPath,
      ...(manifest.spJoomla?.previousRevision ? { previousRevision: manifest.spJoomla.previousRevision } : {})
    };
    deferred.push({ id: summary.id, key: summary.key, etag: summary.etag, rootId: root.id, entryPointUrl: descriptor.entryPointUrl, manifestJson: JSON.stringify(replacement) });
    const styles = descriptors.get(`${root.id}:${summary.key}`).descriptor.styles;
    if (descriptor.type === 'Module') {
      next.moduleStyles[summary.key] = styles;
      next.moduleStyleRevisions[summary.key] ??= {};
      next.moduleStyleRevisions[summary.key][summary.entryPointUrl] = styles;
      next.moduleStyleRevisions[summary.key][descriptor.entryPointUrl] = styles;
    }
  }
  return { configuration: next, deferred };
}

/** Export for focused in-memory tests; callers supply file access and commits. */
export async function commitRootActiveUsage({ admin }, plan, { isCurrent, configurationETag } = {}) {
  if (isCurrent && isCurrent() !== true) throw new Error('Operação de raízes cancelada.');
  if (typeof configurationETag !== 'string' || !configurationETag) throw new Error('Recibo da configuração de raízes ausente para redirecionamento.');
  return admin.extensions.update(plan.id, { entryPointUrl: plan.entryPointUrl, manifestJson: plan.manifestJson }, { etag: plan.etag, revisionSwap: true });
}

/*
 * `webUrl`: URL server-relative do site (ex.: "/sites/example").
 * `transportFactory`: fábrica de transporte compatível com
 *   createSharePointRestClient; testes locais passam uma fábrica que
 *   devolve um transporte fake/em memória.
 * `lists`: mapa { articles, categories, tags, menu } -> { listId } ou
 *   { listPath }; domínios omitidos ficam fora do registro e, portanto,
 *   fora dos repositories (tags/menu são opcionais para o adapter).
 * `fields`/`pageSize`/`now`: passados adiante para createSPMiddleAdapter.
 * `config`: configuração do site SPJOOMLA (createConfig).
 */
export function createSPJoomlaSharePointApp({
  webUrl,
  transportFactory,
  repositoryMutationTransportFactory,
  moduleLayoutColumn,
  extensionTypeColumn,
  extensionStorageColumn,
  lists = {},
  fields,
  pageSize,
  now,
  cacheMs,
  componentPorts = {},
  componentServiceConfig = {},
  config = {},
  rootJournalStorage,
  extensionRootsPort,
  rootReplacementJournal: suppliedRootReplacementJournal
} = {}) {
  const dataSources = createSPJoomlaDataSources({ webUrl, transportFactory, lists });
  const repositories = createSPJoomlaSPMiddleRepositories(dataSources, {
    mutationTransportFactory: repositoryMutationTransportFactory,
    ...(moduleLayoutColumn !== undefined ? { moduleLayoutColumn } : {}),
    ...(extensionTypeColumn !== undefined ? { extensionTypeColumn } : {}),
    ...(extensionStorageColumn !== undefined ? { extensionStorageColumn } : {})
  });
  if (!repositories.articles) throw new TypeError('lists.articles é obrigatório para montar o adapter SPMIDDLE do SPJOOMLA.');
  if (!repositories.categories) throw new TypeError('lists.categories é obrigatório para montar o adapter SPMIDDLE do SPJOOMLA.');

  const adapter = createSPMiddleAdapter({
    articleRepository: withErrorTranslation(repositories.articles),
    categoryRepository: withErrorTranslation(repositories.categories),
    tagRepository: withErrorTranslation(repositories.tags),
    menuRepository: withErrorTranslation(repositories.menu),
    fields,
    pageSize,
    now,
    cacheMs
  });

  const siteConfig = createConfig(config);
  const content = createContentService(adapter, siteConfig);

  let rootReplacementJournal = null;
  try { rootReplacementJournal = suppliedRootReplacementJournal ?? (rootJournalStorage ? createRootReplacementJournal({ storage: rootJournalStorage, webUrl }) : null); }
  catch { /* Without durable storage, service rejects capacity replacement. */ }
  const rootsRuntime = extensionRootsPort ? { port: extensionRootsPort, journal: rootReplacementJournal, service: null } : null;
  return Object.freeze({ dataSources, repositories, adapter, content, config: siteConfig, componentPorts, componentServiceConfig, rootReplacementJournal, rootsRuntime });
}
