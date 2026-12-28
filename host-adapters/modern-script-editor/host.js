/*
 * Host do Modern Script Editor para o site público e o painel administrativo.
 * scripts/deploy-sharepoint.mjs injeta a configuração e publica este arquivo em
 * host/ de cada release imutável; a mesma release nunca é regravada.
 * O painel é escolhido pelo contêiner da página, nunca pela URL.
 */
import { resolveInstallationContext } from './installation-context.js';
import { prepareMseLayout, bindMseLayoutLifecycle } from './mse-layout.js';
import { createMountWindow, createSharedExtensionsReader, disableSpaInterception } from './roots-window.js';
import { createInstallationPreflight } from './installation-preflight.js';
const PRECONFIGURED = /* SPJOOMLA_CONFIG */ null;
// Generic copied package has null; deployment may inject one explicit object.
let CONFIG = PRECONFIGURED ?? {};
let extensionRootsService;
const GENERIC_INSTALLATION = !PRECONFIGURED?.lists;
const SITE_ROOT = '[data-spjoomla-site]';
const ADMIN_ROOT = '[data-spjoomla-admin-root]';
const HOST_VISITS_WARNING = 'SPJOOMLA: registro R-06 indisponível.';
const HOST_COMPONENT_PORTS_WARNING = 'SPJOOMLA: adapters de componentes indisponíveis.';
const COMPONENT_PORT_FACTORY = 'SPJOOMLA_COMPONENT_PORTS_FACTORY';
const COMPONENT_PORT_NAMES = new Set(['lists', 'files', 'rest', 'identity']);
const warnComponentPortsUnavailable = () => {
  try { console.warn(HOST_COMPONENT_PORTS_WARNING, 'unavailable'); } catch { /* Optional capabilities must not block mounting. */ }
};
const ownValue = (value, key) => {
  if (!value || typeof value !== 'object') return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
};

const STRONG_ETAG = /^"[\x21\x23-\x7e]*"$/;
const DEFINITE_DELETE_ERRORS = new Set([
  'etag-required', 'invalid-id', 'invalid-source', 'source-not-allowed',
  'capability-unavailable', 'not-found', 'access-denied', 'concurrency-conflict'
]);

function requireStrongEtag(etag) {
  if (typeof etag !== 'string' || !STRONG_ETAG.test(etag)) {
    throw Object.assign(new TypeError('Exclusão requer uma ETag forte e específica.'), { code: 'etag-required' });
  }
  return etag;
}

function uncertainDeleteError(error) {
  const status = Number.isSafeInteger(error?.status) ? error.status : null;
  if (error?.code === 'write-uncertain') return error;
  if (DEFINITE_DELETE_ERRORS.has(error?.code) || (status !== null && status >= 400 && status < 500)) return error;
  return Object.assign(new Error('Resultado da exclusão incerto; releia o registro antes de decidir nova tentativa.'), {
    code: 'write-uncertain',
    cause: error
  });
}

export function createHostIdentityPort(currentUser) {
  const id = ownValue(currentUser, 'Id');
  if (!Number.isSafeInteger(id) || id <= 0) return undefined;
  const identity = Object.freeze({ id });
  return Object.freeze({ getCurrentUser: async () => identity });
}

export function createHostComponentPorts({ lists, files, rest, identity } = {}) {
  const ports = {};
  if (lists !== undefined) {
    if (!lists || typeof lists.read !== 'function' || typeof lists.create !== 'function' || typeof lists.update !== 'function') throw new TypeError('componentPorts.lists requer read/create/update aprovados pelo host.');
    if (lists.delete !== undefined && typeof lists.delete !== 'function') throw new TypeError('componentPorts.lists.delete deve ser uma função aprovada pelo host.');
    const listPort = {
      read: (...args) => lists.read(...args),
      create: (...args) => lists.create(...args),
      update: (...args) => lists.update(...args)
    };
    if (typeof lists.delete === 'function') {
      listPort.delete = async (source, id, options = {}) => {
        const etag = requireStrongEtag(options?.etag);
        try {
          return await lists.delete(source, id, { etag, ...(options.signal !== undefined ? { signal: options.signal } : {}) });
        } catch (error) {
          throw uncertainDeleteError(error);
        }
      };
    }
    ports.lists = Object.freeze(listPort);
  }
  if (files !== undefined) {
    if (!files || typeof files.upload !== 'function') throw new TypeError('componentPorts.files requer upload aprovado pelo host.');
    ports.files = files;
  }
  if (rest !== undefined) {
    if (!rest || typeof rest.request !== 'function') throw new TypeError('componentPorts.rest requer request aprovado pelo host.');
    ports.rest = rest;
  }
  if (identity !== undefined) {
    if (!identity || typeof identity.getCurrentUser !== 'function') throw new TypeError('componentPorts.identity requer getCurrentUser aprovado pelo host.');
    ports.identity = Object.freeze({
      async getCurrentUser() {
        let current;
        try { current = await identity.getCurrentUser(); }
        catch (error) {
          throw Object.assign(new Error('Identidade do backend indisponível.'), { code: 'identity-unavailable', cause: error });
        }
        if (current === null || current === undefined) return null;
        const id = ownValue(current, 'id');
        if (!Number.isSafeInteger(id) || id <= 0) {
          throw Object.assign(new TypeError('Identidade do backend indisponível.'), { code: 'identity-unavailable' });
        }
        return Object.freeze({ id });
      }
    });
  }
  return Object.freeze(ports);
}

function readComponentPortRecord(value) {
  if (value === undefined || value === null) return Object.create(null);
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('componentPorts deve ser um objeto.');
  const ports = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !COMPONENT_PORT_NAMES.has(key)) throw new TypeError('componentPorts contém uma capacidade desconhecida.');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new TypeError('componentPorts não aceita propriedades dinâmicas.');
    ports[key] = descriptor.value;
  }
  return ports;
}

async function createMountedComponentPorts({ surface, currentUser, component } = {}) {
  let configuredPorts;
  try { configuredPorts = readComponentPortRecord(ownValue(CONFIG, 'componentPorts')); }
  catch { configuredPorts = Object.create(null); warnComponentPortsUnavailable(); }

  const factoryDescriptor = Object.getOwnPropertyDescriptor(globalThis, COMPONENT_PORT_FACTORY);
  if (factoryDescriptor) {
    if (!Object.hasOwn(factoryDescriptor, 'value') || typeof factoryDescriptor.value !== 'function') {
      warnComponentPortsUnavailable();
    } else {
      try {
        const supplied = readComponentPortRecord(await factoryDescriptor.value(Object.freeze({
          surface,
          webUrl: typeof CONFIG.webUrl === 'string' ? CONFIG.webUrl : undefined,
          libraryPath: typeof CONFIG.libraryPath === 'string' ? CONFIG.libraryPath : undefined,
          ...component
        })));
        for (const key of Object.keys(supplied)) {
          if (Object.hasOwn(configuredPorts, key)) {
            warnComponentPortsUnavailable();
            continue;
          }
          configuredPorts[key] = supplied[key];
        }
      } catch {
        warnComponentPortsUnavailable();
      }
    }
  }

  const identity = configuredPorts.identity ?? createHostIdentityPort(currentUser);
  try { return createHostComponentPorts({ ...configuredPorts, identity }); }
  catch {
    warnComponentPortsUnavailable();
    return createHostComponentPorts({ identity: createHostIdentityPort(currentUser) });
  }
}

function createMountedComponentPortsResolver({ surface, currentUser, componentPorts }) {
  return async (row) => {
    if (!row?.storageJson) return componentPorts;
    const { componentDefinitionsFromManifest, componentStorageBindings, componentStorageState } =
      await import('../libraries/spjoomla/modules/component-runtime.js');
    if (componentStorageState(row).status !== 'ready') return componentPorts;
    const bindings = componentStorageBindings(row).resources;
    const storageBindings = Object.freeze(Object.fromEntries(
      componentDefinitionsFromManifest(row).storage.map(({ key }) => {
        const { listId, kind, serverRelativeUrl, title } = bindings[key];
        return [key, Object.freeze({ listId, kind, serverRelativeUrl, title })];
      })
    ));
    return createMountedComponentPorts({
      surface, currentUser, component: { componentId: row.key, storageBindings }
    });
  };
}

export function createHostVisitsHook(visits, warn = (...args) => globalThis.console?.warn?.(...args)) {
  const reportFailure = () => { try { warn(HOST_VISITS_WARNING); } catch { /* R-06 must never interrupt site navigation. */ } };
  return ({ route, session } = {}) => {
    if (!visits || typeof visits.onPageRendered !== 'function') return;
    const id = ownValue(session, 'id');
    const name = ownValue(session, 'name');
    if (!Number.isSafeInteger(id) || id <= 0 || typeof name !== 'string' || !name.trim() || name.length > 255) return;
    try {
      void Promise.resolve(visits.onPageRendered({ route, session: { name, id } })).catch(reportFailure);
    } catch { reportFailure(); }
  };
}

export function createConfiguredHostVisits({ config, createVisits, webUrl, transportFactory, warn } = {}) {
  const visitsConfig = ownValue(config, 'visits');
  if (!visitsConfig || typeof visitsConfig !== 'object' || ownValue(visitsConfig, 'enabled') !== true
    || typeof createVisits !== 'function') return undefined;
  try {
    return createVisits({
      config: { visits: visitsConfig }, webUrl,
      listRefs: ownValue(visitsConfig, 'listRefs'),
      capabilities: ownValue(visitsConfig, 'capabilities'), transportFactory, warn
    });
  } catch { try { warn?.(HOST_VISITS_WARNING); } catch { /* Optional R-06 diagnostics are fail-open. */ } return undefined; }
}

export function disposeVisitsWhenPageLeaves(visits, target = globalThis) {
  if (!visits || typeof target?.addEventListener !== 'function') return () => {};
  let disposed = false;
  const onPageHide = event => {
    if (event?.persisted || disposed) return;
    disposed = true;
    target.removeEventListener?.('pagehide', onPageHide);
    try { visits.dispose(); } catch { /* Cleanup cannot block page exit. */ }
  };
  target.addEventListener('pagehide', onPageHide);
  return () => target.removeEventListener?.('pagehide', onPageHide);
}

// Reuse the existing journal protocol, changing only its exact physical paths.
// Readback is translated back for that protocol's strict identity comparison.
export function createHostExtensionUninstallJournal({ createJournal, transport, mutationTransportFactory, webUrl, libraryPath, key }) {
  const original = `${libraryPath}/component-storage`;
  const target = `${libraryPath}/extension-uninstalls`;
  const quote = value => encodeURIComponent(value.replaceAll("'", "''"));
  const adapt = client => ({ request: async (url, options) => {
    const mapped = url.replace(quote(`${original}/${key}.json`), quote(`${target}/${key}.json`)).replace(quote(original), quote(target));
    const response = await client.request(mapped, options);
    const record = response?.data?.d ?? response?.data;
    if (record?.ServerRelativeUrl !== `${target}/${key}.json`) return response;
    const data = { ...record, ServerRelativeUrl: `${original}/${key}.json` };
    return { ...response, data: response.data?.d ? { ...response.data, d: data } : data };
  } });
  return createJournal({ transport: adapt(transport), mutationTransportFactory: guard => adapt(mutationTransportFactory(guard)), webUrl, libraryPath, key });
}

export async function createConfiguredHostUninstall({ app, roots, webUrl, libraryPath, uninstallPort, ownershipStore, journalStoreFor, createService }) {
  if (!roots?.inspect || !roots?.remove || !app?.admin || typeof libraryPath !== 'string') return null;
  const journalPath = `${libraryPath}/extension-uninstalls`;
  const verifiedRoots = { ...roots, async inspect(options) {
    const view = await roots.inspect(options);
    if (view?.status !== 'ready' || !STRONG_ETAG.test(view.etag ?? '') || !Array.isArray(view.configuration?.joomlaDiscoveryRoots)
      || view.configuration.joomlaDiscoveryRoots.some(root => typeof root.baseUrl !== 'string'
        || root.baseUrl === journalPath || journalPath.startsWith(`${root.baseUrl.replace(/\/$/, '')}/`)
        || root.baseUrl.startsWith(`${journalPath}/`))) throw Object.assign(new Error('Raízes desconhecidas ou sobrepostas ao journal de desinstalação.'), { reason: 'roots-unknown' });
    return view;
  } };
  await verifiedRoots.inspect();
  return createService({ admin: app.admin, repositories: app.repositories, roots: verifiedRoots, uninstallPort, ownershipStore, journalStoreFor, libraryPath });
}

async function readInstalledExtensions({ writable = false } = {}) {
  const fallback = {
    joomlaDiscoveryRoots: CONFIG.joomlaDiscoveryRoots ?? [],
    moduleStyles: CONFIG.moduleStyles ?? {},
    moduleStyleRevisions: CONFIG.moduleStyleRevisions ?? {}
  };
  const prefix = 'SPJOOMLA: configuração de extensões indisponível; usando a configuração da publicação.';
  const controller = new AbortController();
  let service;
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      try { console.warn(prefix, 'timeout'); } catch { /* The deadline must always release the mount. */ }
      resolve({ service: service ?? null, configuration: fallback, source: 'fallback' });
    }, 4000);
  });
  const work = (async () => {
    try {
      const [rootsModule, serviceModule, restModule, filesModule, mediaModule, helperModule] = await Promise.all([
        import('../libraries/spjoomla/infrastructure/sharepoint-extension-roots.js'),
        import('../libraries/spjoomla/application/extension-roots-service.js'),
        import('../libraries/vendor/spmiddle/sharepoint-rest-browser/src/index.js'),
        import('../libraries/vendor/spmiddle/sharepoint-files/src/files.js'),
        import('../libraries/spjoomla/infrastructure/sharepoint-media-folder.js'),
        import('../libraries/spjoomla/application/installed-extension-configuration.js')
      ]);
      const { createSharePointRestClient } = restModule;
      const transport = createSharePointRestClient({ webUrl: CONFIG.webUrl || '/' });
      if (controller.signal.aborted) return { service: null, configuration: fallback, source: 'fallback' };
      const port = rootsModule.createSharePointExtensionRootsPort({ webUrl: CONFIG.webUrl, libraryPath: CONFIG.libraryPath, transport,
        mutationTransportFactory: writable ? guard => createSharePointRestClient({ webUrl: CONFIG.webUrl, fetchImpl: (url, init) => { guard(); return fetch(url, init); } }) : undefined,
        fileClientFactory: ({ webUrl, root }) => {
          const client = filesModule.createSharePointFileClient({ transport: mediaModule.toSharePointFileTransport(createSharePointRestClient({ webUrl: webUrl || '/' })), libraryPath: root.baseUrl });
          return { listFolders: client.listFoldersAll, downloadFile: client.downloadFile };
        }
      });
      service = serviceModule.createExtensionRootsService({ port });
      if (controller.signal.aborted) return { service, configuration: fallback, source: 'fallback' };
      const result = await helperModule.loadInstalledExtensionConfiguration({ service, webUrl: CONFIG.webUrl, fallback, signal: controller.signal });
      return { ...result };
    } catch {
      if (!controller.signal.aborted) { try { console.warn(prefix, 'read-error'); } catch { /* Diagnostics cannot interrupt startup. */ } }
      return { service: controller.signal.aborted ? service ?? null : null, configuration: fallback, source: 'fallback' };
    }
  })();
  try { return await Promise.race([work, deadline]); }
  finally { clearTimeout(timer); }
}

// Leitura das extensões instaladas: uma vez por página, compartilhada por todas
// as raízes (full/header/footer e painel); ver createSharedExtensionsReader.
const extensionsForRoot = createSharedExtensionsReader({ read: readInstalledExtensions, adminSelector: ADMIN_ROOT });

async function mountSite(root, extensions) {
  const [{ mountSPJoomlaSite }, { createSharePointRestClient }] = await Promise.all([
    import('../libraries/spjoomla/composition/mountSPJoomlaSite.js'),
    import('../libraries/vendor/spmiddle/sharepoint-rest-browser/src/index.js')
  ]);
  // Sem autenticação própria: a sessão exibida pelo módulo de login é a do SharePoint.
  const user = await fetch(`${CONFIG.webUrl === '/' ? '' : CONFIG.webUrl}/_api/web/currentuser?$select=Id,Title`, { headers: { accept: 'application/json;odata=nometadata' } })
    .then((response) => (response.ok ? response.json() : null)).catch(() => null);
  const userId = Number.isSafeInteger(user?.Id) && user.Id > 0 ? user.Id : undefined;
  const publicSession = userId !== undefined && typeof user?.Title === 'string' && user.Title.trim()
    ? { name: user.Title, id: userId } : undefined;
  const installed = extensions ? await extensions : null;
  const maps = installed?.configuration ?? CONFIG;
  const siteConfig = CONFIG.initialSite ?? {};
  let visits;
  if (siteConfig.visits?.enabled === true) {
    try {
      const { createSPJoomlaVisits } = await import('../libraries/spjoomla/composition/createSPJoomlaVisits.js');
      visits = createConfiguredHostVisits({ config: siteConfig, createVisits: createSPJoomlaVisits,
        webUrl: CONFIG.webUrl, transportFactory: ({ webUrl }) => createSharePointRestClient({ webUrl: webUrl || '/' }),
        warn: () => { try { console.warn(HOST_VISITS_WARNING); } catch { /* Diagnostics cannot interrupt rendering. */ } } });
    } catch { try { console.warn(HOST_VISITS_WARNING); } catch { /* R-06 is optional. */ } }
  }
  const onPageRendered = createHostVisitsHook(visits);
  const componentPorts = await createMountedComponentPorts({ surface: 'site', currentUser: user });
  const componentPortsForRow = createMountedComponentPortsResolver({ surface: 'site', currentUser: user, componentPorts });
  // Ordem A fase 2: transporte de armazenamento para resolução por vínculos
  // (lists(guid'…')) do StorageJson — somente usado quando o host NÃO fornece
  // port `lists` legada (precedência da factory/CONFIG intacta).
  const componentStorageTransport = createSharePointRestClient({ webUrl: CONFIG.webUrl || '/' });
  try {
    await mountSPJoomlaSite({ root, moduleStyles: maps.moduleStyles ?? {}, moduleStyleRevisions: maps.moduleStyleRevisions ?? {},
      config: { ...siteConfig, session: publicSession }, onPageRendered,
      componentPorts, componentPortsForRow, componentServiceConfig: CONFIG.componentServiceConfig ?? {},
      componentStorageTransport,
      webUrl: CONFIG.webUrl, lists: CONFIG.lists, cacheMs: 5000,
      transportFactory: ({ webUrl }) => createSharePointRestClient({ webUrl: webUrl || '/' }) });
    disposeVisitsWhenPageLeaves(visits);
  } catch (error) {
    try { visits?.dispose(); } catch { /* Optional service cleanup cannot replace the mount error. */ }
    throw error;
  }
}

async function mountAdmin(root, extensions) {
  const [{ createSPJoomlaAdminApp }, { createAdminApplication }, { attachRichTextEditor }, { createSharePointFileClient }, { createSharePointRestClient }, { createAtomicExtensionKeyGuard }, { toSharePointFileTransport, withSharePointMediaFolder }, { configureListMemoryScope }, { createSharePointTemplateRevisionFiles }, { probeModuleLayoutColumn, probeExtensionTypeColumn, probeExtensionStorageColumn }] = await Promise.all([
    import('../libraries/spjoomla/composition/createSPJoomlaAdminApp.js'),
    import('../administrator/components/com_spjoomla/app.js'),
    import('../administrator/components/com_spjoomla/editor.js'),
    import('../libraries/vendor/spmiddle/sharepoint-files/src/files.js'),
    import('../libraries/vendor/spmiddle/sharepoint-rest-browser/src/index.js'),
    import('../libraries/spjoomla/infrastructure/spmiddle-extension-guard.js'),
    import('../libraries/spjoomla/infrastructure/sharepoint-media-folder.js'),
    import('../administrator/components/com_spjoomla/list-memory.js'),
    import('../libraries/spjoomla/infrastructure/sharepoint-template-revision-files.js'),
    import('../libraries/spjoomla/infrastructure/sharepoint-installation.js')
  ]);
  // Escopo da memória de filtros: o site é obrigatório (todos os sites do
  // tenant dividem a mesma origem do sessionStorage) e o usuário entra por
  // um id NUMÉRICO opaco do SharePoint — nunca e-mail/login, que seriam
  // dado pessoal gravado no índice do storage. Sem rede, o id fica ausente
  // e a memória segue por site, que é o comportamento seguro.
  const memoryUser = await fetch(`${CONFIG.webUrl === '/' ? '' : CONFIG.webUrl}/_api/web/currentuser?$select=Id`, { headers: { accept: 'application/json;odata=nometadata' } })
    .then((response) => (response.ok ? response.json() : null)).catch(() => null);
  const installed = extensions ? await extensions : null;
  const maps = installed?.configuration ?? CONFIG;
  const componentPorts = await createMountedComponentPorts({ surface: 'admin', currentUser: memoryUser });
  const componentPortsForRow = createMountedComponentPortsResolver({ surface: 'admin', currentUser: memoryUser, componentPorts });
  if (installed?.service) extensionRootsService = installed.service;
  configureListMemoryScope({ site: CONFIG.webUrl, user: memoryUser?.Id !== undefined ? String(memoryUser.Id) : '' });
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = new URL('./admin.scoped.css', import.meta.url).href;
  document.head.append(stylesheet);
  const fileClient = ({ webUrl }) => {
    const transport = createSharePointRestClient({ webUrl: webUrl || '/' });
    const client = createSharePointFileClient({ transport: toSharePointFileTransport(transport), libraryPath: CONFIG.libraryPath });
    return {
      ...client,
      // O cliente do SPMIDDLE não exclui arquivos; recycle() mantém a exclusão recuperável pela lixeira.
      deleteFile: ({ folderPath, fileName }) => transport.request(`${webUrl === '/' ? '' : webUrl}/_api/web/GetFileByServerRelativeUrl('${CONFIG.libraryPath}/${folderPath}/${encodeURIComponent(fileName).replaceAll("'", "''")}')/recycle()`, { method: 'POST' })
    };
  };
  const [{ loadJoomlaBlogPackage }, { createSampleDataJournal }, { createSharePointExtensionMigrationJournal }, { createSharePointComponentStorageJournal }] = await Promise.all([
    import('../plugins/sampledata/blog/blog.js'),
    import('../libraries/spjoomla/infrastructure/sample-data-journal.js'),
    import('../libraries/spjoomla/infrastructure/sharepoint-extension-migration-journal.js'),
    import('../libraries/spjoomla/infrastructure/sharepoint-component-storage-journal.js')
  ]);
  let sampleDataJournalStore;
  try { sampleDataJournalStore = createSampleDataJournal({ storage: globalThis.localStorage, key: `spjoomla:sampledata:${CONFIG.webUrl}:joomla-blog`, locks: globalThis.navigator?.locks }); }
  catch { /* A missing durable journal disables installation, not the editor. */ }
  const releaseBase = new URL('../', import.meta.url).pathname;
  const sampleDataPackageLoader = async () => loadJoomlaBlogPackage({ releaseBase: CONFIG.sampleData?.releaseBase ?? releaseBase,
    mediaBase: CONFIG.sampleData?.mediaBase ?? `${releaseBase}media/sampledata/joomla-blog` });
  const migrationJournalFactory = (key, isCurrent) => createSharePointExtensionMigrationJournal({
    transport: createSharePointRestClient({ webUrl: CONFIG.webUrl || '/' }), webUrl: CONFIG.webUrl, libraryPath: CONFIG.libraryPath, key,
    mutationTransportFactory: guard => createSharePointRestClient({ webUrl: CONFIG.webUrl || '/', fetchImpl: (url, init) => { guard(); return fetch(url, init); } })
  });
  // Journal do assistente de preparação (Ordem A fase 2): arquivo por chave de
  // componente em <libraryPath>/component-storage/<key>.json — recibos de
  // criação parcial para retomada sem regravação; limpo ao gravar vínculos.
  const componentStorageJournalFactory = (key) => createSharePointComponentStorageJournal({
    transport: createSharePointRestClient({ webUrl: CONFIG.webUrl || '/' }), webUrl: CONFIG.webUrl, libraryPath: CONFIG.libraryPath, key,
    mutationTransportFactory: guard => createSharePointRestClient({ webUrl: CONFIG.webUrl || '/', fetchImpl: (url, init) => { guard(); return fetch(url, init); } })
  });
  let componentOwnershipStore;
  try {
    const { createSharePointComponentOwnershipStore } = await import('../libraries/spjoomla/infrastructure/sharepoint-component-ownership.js');
    componentOwnershipStore = createSharePointComponentOwnershipStore({
      transport: createSharePointRestClient({ webUrl: CONFIG.webUrl || '/' }), webUrl: CONFIG.webUrl, libraryPath: CONFIG.libraryPath,
      mutationTransportFactory: guard => createSharePointRestClient({ webUrl: CONFIG.webUrl || '/', fetchImpl: (url, init) => { guard(); return fetch(url, init); } })
    });
  } catch { /* Without durable ownership evidence, existing resources remain preserved. */ }
  // A escolha de módulo só pode ser persistida depois de um readback estrito
  // da coluna. Erros e incompatibilidades mantêm o painel funcional, mas sem
  // essa capacidade; nunca inferimos o schema pela forma de uma linha.
  let moduleLayoutColumn;
  try {
    const probe = await probeModuleLayoutColumn({
      transport: createSharePointRestClient({ webUrl: CONFIG.webUrl || '/' }),
      webUrl: CONFIG.webUrl || '/',
      ...(CONFIG.listPrefix !== undefined ? { listPrefix: CONFIG.listPrefix } : {})
    });
    if (probe.reason === 'compatible') moduleLayoutColumn = true;
  } catch {
    try { console.warn('SPJOOMLA: schema da coluna ModuleLayout não pôde ser confirmado; seletor de layout de módulo desabilitado.'); } catch { /* O diagnóstico não deve interromper a montagem. */ }
  }
  // Componentes externos (CONTRATO §1): a gravação de Type=Component exige a
  // prova de readback da coluna Type com a opção Component. Sem probe
  // compatível, o painel funciona normalmente e o registro de componente é
  // recusado com erro claro (fail-closed) — módulos/plugins seguem.
  let extensionTypeColumn;
  try {
    const probe = await probeExtensionTypeColumn({
      transport: createSharePointRestClient({ webUrl: CONFIG.webUrl || '/' }),
      webUrl: CONFIG.webUrl || '/',
      ...(CONFIG.listPrefix !== undefined ? { listPrefix: CONFIG.listPrefix } : {})
    });
    if (probe.reason === 'compatible') extensionTypeColumn = true;
  } catch {
    try { console.warn('SPJOOMLA: schema da coluna Type não pôde ser confirmado; registro de componentes externos desabilitado.'); } catch { /* O diagnóstico não deve interromper a montagem. */ }
  }
  // Ordem A fase 2 (schemaVersion 4): mesmo fail-closed para a coluna
  // StorageJson (vínculos por GUID). Sem probe compatível, gravações de
  // storageJson são descartadas pelo write-guard; todo o resto segue.
  let extensionStorageColumn;
  try {
    const probe = await probeExtensionStorageColumn({
      transport: createSharePointRestClient({ webUrl: CONFIG.webUrl || '/' }),
      webUrl: CONFIG.webUrl || '/',
      ...(CONFIG.listPrefix !== undefined ? { listPrefix: CONFIG.listPrefix } : {})
    });
    if (probe.reason === 'compatible') extensionStorageColumn = true;
  } catch {
    try { console.warn('SPJOOMLA: schema da coluna StorageJson não pôde ser confirmado; preparação de armazenamento desabilitada.'); } catch { /* O diagnóstico não deve interromper a montagem. */ }
  }
  const webUrl = CONFIG.webUrl || '/';
  const assertAtomicExtensionKey = createAtomicExtensionKeyGuard({ transport: createSharePointRestClient({ webUrl }), webUrl, listId: CONFIG.lists.extensions?.listId });
  const joomlaFileClientFactory = ({ webUrl, root }) => {
    const client = createSharePointFileClient({ transport: toSharePointFileTransport(createSharePointRestClient({ webUrl: webUrl || '/' })), libraryPath: root.baseUrl });
    return { listFolders: client.listFoldersAll, listFiles: client.listFilesAll, downloadFile: client.downloadFile };
  };
  const app = createSPJoomlaAdminApp({
    webUrl: CONFIG.webUrl,
    transportFactory: ({ webUrl }) => createSharePointRestClient({ webUrl: webUrl || '/' }),
    repositoryMutationTransportFactory: guard => createSharePointRestClient({ webUrl: CONFIG.webUrl || '/', fetchImpl: (url, init) => { guard(); return fetch(url, init); } }),
    extensionsFileClientFactory: GENERIC_INSTALLATION ? undefined : fileClient,
    templateRevisionFileClientFactory: ({ webUrl }) => createSharePointTemplateRevisionFiles({ webUrl: webUrl || '/',
      fileClient: createSharePointFileClient({ transport: toSharePointFileTransport(createSharePointRestClient({ webUrl: webUrl || '/' })), libraryPath: webUrl || '/' }) }),
    joomlaDiscoveryRoots: maps.joomlaDiscoveryRoots ?? [],
    approvedPackageAssets: GENERIC_INSTALLATION ? {moduleStyles:CONFIG.moduleStyles,moduleStyleRevisions:CONFIG.moduleStyleRevisions} : undefined,
    joomlaFileClientFactory,
    assertAtomicExtensionKey,
    mediaFileClientFactory: ({webUrl}) => withSharePointMediaFolder({fileClient:fileClient({webUrl}),transport:createSharePointRestClient({webUrl:webUrl || '/'}),libraryPath:CONFIG.libraryPath}),
    lists: CONFIG.lists,
    ...(CONFIG.listPrefix !== undefined ? { listPrefix: CONFIG.listPrefix } : {}),
    ...(moduleLayoutColumn === true ? { moduleLayoutColumn: true } : {}),
    ...(extensionTypeColumn === true ? { extensionTypeColumn: true } : {}),
    ...(extensionStorageColumn === true ? { extensionStorageColumn: true } : {}),
    componentPorts,
    componentServiceConfig: CONFIG.componentServiceConfig ?? {},
    sampleDataPackageLoader, sampleDataJournalStore,
    extensionMigrationJournalFactory: migrationJournalFactory,
    componentStorageJournalFactory,
    componentOwnershipStore,
    config: CONFIG.initialSite
  });
  let extensionUninstallService;
  try {
    const [{ createExtensionUninstallService }, { createSharePointExtensionUninstallPort }] = await Promise.all([
      import('../libraries/spjoomla/application/extension-uninstall-service.js'),
      import('../libraries/spjoomla/infrastructure/sharepoint-extension-uninstall.js')
    ]);
    const transport = createSharePointRestClient({ webUrl });
    const mutationTransportFactory = guard => createSharePointRestClient({ webUrl, fetchImpl: (url, init) => { guard(); return fetch(url, init); } });
    extensionUninstallService = await createConfiguredHostUninstall({ app, roots: installed?.source === 'fallback' ? null : extensionRootsService, webUrl, libraryPath: CONFIG.libraryPath,
      createService: createExtensionUninstallService, ownershipStore: app.componentOwnershipStore,
      uninstallPort: createSharePointExtensionUninstallPort({ transport, webUrl, libraryPath: CONFIG.libraryPath, mutationTransportFactory }),
      journalStoreFor: key => createHostExtensionUninstallJournal({ createJournal: createSharePointComponentStorageJournal,
        transport, mutationTransportFactory, webUrl, libraryPath: CONFIG.libraryPath, key })
    });
  } catch { /* Unknown roots or missing adapters disable destructive actions, not the panel. */ }
  let coreUninstallService;
  try {
    const [{ createCoreUninstallService }, { createSharePointCoreUninstallPort }, { createInstallationJournal }] = await Promise.all([
      import('../libraries/spjoomla/application/core-uninstall-service.js'),
      import('../libraries/spjoomla/infrastructure/sharepoint-core-uninstall.js'),
      import('../libraries/spjoomla/infrastructure/installation-journal.js')
    ]);
    const uninstallTransport = createSharePointRestClient({ webUrl });
    const installJournalStore = createInstallationJournal({ storage: globalThis.localStorage, key: `spjoomla:installation:${webUrl}` });
    coreUninstallService = createCoreUninstallService({
      port: createSharePointCoreUninstallPort({ transport: uninstallTransport, webUrl, libraryPath: CONFIG.libraryPath, mutationTransportFactory: guard => createSharePointRestClient({ webUrl, fetchImpl: (url, init) => { guard(); return fetch(url, init); } }) }),
      journalStore: installJournalStore,
      locks: globalThis.navigator?.locks?.request ? { withLock: operation => navigator.locks.request(`spjoomla:installation:${webUrl}`, { mode: 'exclusive' }, operation) } : undefined
    });
  } catch { /* Missing adapters disable destructive actions, not the panel. */ }
  let extensionImportService;
  // The first persisted overlay must not hide roots configured by a legacy
  // bootstrap. Those installations can keep using the existing roots flow.
  if (extensionRootsService && !(installed?.source === 'fallback' && maps.joomlaDiscoveryRoots?.length)) {
    const [{ createExtensionImportService }, { createSharePointExtensionImportStorage }] = await Promise.all([
      import('../libraries/spjoomla/application/extension-import-service.js'),
      import('../libraries/spjoomla/infrastructure/sharepoint-extension-import.js')
    ]);
    const libraryPath = CONFIG.libraryPath;
    const storage = createSharePointExtensionImportStorage({ webUrl, libraryPath,
      transport: createSharePointRestClient({ webUrl }),
      mutationTransportFactory: guard => createSharePointRestClient({ webUrl, fetchImpl: (url, init) => { guard(); return fetch(url, init); } }),
      fileClient: root => joomlaFileClientFactory({ webUrl, root })
    });
    extensionImportService = createExtensionImportService({ libraryPath, roots: extensionRootsService, storage,
      admin: app.admin, repositories: app.repositories, assertAtomicKey: assertAtomicExtensionKey, supportsComponents: extensionTypeColumn === true });
  }
  const application = createAdminApplication({
    adminService: app.admin,
    pluginRuntime: app.adminPlugins,
    autoStart: false,
    discoveryService: app.discovery,
    templateRevisionService: app.templateRevision,
    mediaService: app.media,
    sampleDataService: app.sampleData,
    extensionRootsService,
    extensionImportService,
    extensionUninstallService,
    coreUninstallService,
    onCoreUninstalled: async () => {
      // Same navigation the install transition uses: return THIS root to the installer, no page reload.
      CONFIG = PRECONFIGURED ?? {};
      await mountGenericInstallation(root);
    },
    extensionMigrationJournalFactory: app.extensionMigrationJournalFactory,
    componentStorageService: app.componentStorage,
    repositories: app.repositories,
    componentPorts, componentPortsForRow,
    componentServiceConfig: app.componentServiceConfig,
    importModule: url => import(url),
    documentRef: { body: root, documentElement: document.documentElement, title: document.title, createElement: tag => document.createElement(tag) },
    richTextEditorFactory: (elementId, options) => attachRichTextEditor(elementId, {
      vendorBaseUrl: new URL('../media/vendor/tinymce', import.meta.url).pathname,
      documentRef: document,
      uploadImage: app.media?.uploadImage,
      ...options
    })
  });
  await application.start();
}

async function mountGenericInstallation(root, layoutControllerRef) {
    const releaseUrl=new URL('../',import.meta.url).href;
    const context = resolveInstallationContext({configured:CONFIG,pageContext:globalThis._spPageContextInfo,locationRef:location,releaseUrl});
    const preflight=createInstallationPreflight({context,releaseUrl});
    // Show a disabled installer when a copied vendor module is missing. Native
    // imports cannot be aborted: bound waiting and offer an explicit retry.
    root.innerHTML=`<section class="spjoomla-loading" aria-label="SPJOOMLA" aria-busy="true"><p role="status" aria-live="polite">${root.matches(SITE_ROOT)?'Carregando o site…':'Carregando o painel…'}</p></section>`;
    let dependencies, importTimer;
    try {
    dependencies=await Promise.race([Promise.all([
       import('../libraries/vendor/spmiddle/sharepoint-rest-browser/src/index.js'),
       import('../libraries/spjoomla/infrastructure/sharepoint-installation.js'),
       import('../libraries/spjoomla/application/installation-service.js'),
       import('../libraries/spjoomla/infrastructure/installation-journal.js'),
       import('../installation/template.js')
    ]),new Promise((_,reject)=>{importTimer=setTimeout(()=>reject(new TypeError('Tempo limite ao importar a infraestrutura.')),8000);})]);
    const names=['createSharePointRestClient','createSharePointInstallationPort','createInstallationService','createInstallationJournal','mountInstallationPage'];
    if(dependencies.some((module,index)=>typeof module[names[index]]!=='function'))throw new TypeError('Contrato de instalação incompatível.');
    } catch {
      root.innerHTML='<section class="spjoomla-installation" role="alert"><h1>Instalação desabilitada</h1><p>Não foi possível importar os módulos obrigatórios da release, incluindo o SPMIDDLE vendorizado. Copie o ZIP genérico completo para a mesma pasta de release, incluindo libraries/vendor/spmiddle; não é necessária uma instalação separada em SiteAssets/spmiddle. Nenhuma lista ou intenção de instalação foi criada nesta tentativa. Após corrigir os recursos, verifique novamente; se o navegador mantiver uma falha de importação, recarregue a página.</p><button type="button" data-install-recheck>Verificar novamente</button></section>';
      root.querySelector?.('[data-install-recheck]')?.addEventListener('click',()=>{
        if(root.isConnected!==false)mountGenericInstallation(root).catch(()=>{
          root.textContent='Contexto de instalação indisponível. Recarregue a página no web atual; nenhuma instalação foi autorizada.';
          root.setAttribute('role','alert');
        });
      });
      layoutControllerRef?.refresh?.();
      return;
    } finally { clearTimeout(importTimer); }
    const [{createSharePointRestClient},{createSharePointInstallationPort},{createInstallationService},{createInstallationJournal},{mountInstallationPage}]=dependencies;
    const transport=createSharePointRestClient({webUrl:context.webUrl});
    let journalStore;
    try { journalStore=createInstallationJournal({storage:globalThis.localStorage,key:`spjoomla:installation:${context.webUrl}`}); }
    catch { /* Absence must fail closed in the service; no journal-free writes. */ }
    const portFor=listPrefix=>createSharePointInstallationPort({...context,listPrefix,transport,mutationTransportFactory:guard=>createSharePointRestClient({webUrl:context.webUrl,fetchImpl:(url,init)=>{guard();return fetch(url,init);}})});
    const locks=globalThis.navigator?.locks?.request ? {withLock:operation=>navigator.locks.request(`spjoomla:installation:${context.webUrl}`,{mode:'exclusive'},operation)} : undefined;
    const service=createInstallationService({portFactory:portFor,journalStore,preflight,locks});
    let uninstaller;
    if (journalStore) {
      try {
        const [{ createCoreUninstallService }, { createSharePointCoreUninstallPort }] = await Promise.all([
          import('../libraries/spjoomla/application/core-uninstall-service.js'),
          import('../libraries/spjoomla/infrastructure/sharepoint-core-uninstall.js')
        ]);
        uninstaller = createCoreUninstallService({ port: createSharePointCoreUninstallPort({ transport, webUrl: context.webUrl, libraryPath: context.libraryPath, mutationTransportFactory: guard => createSharePointRestClient({ webUrl: context.webUrl, fetchImpl: (url, init) => { guard(); return fetch(url, init); } }) }), journalStore, locks });
      } catch { /* Without a verified uninstall adapter the installer simply omits "Concluir a desinstalação". */ }
    }
    const style=document.createElement('link');style.rel='stylesheet';style.href=new URL('../media/installation/installation.css',import.meta.url).href;document.head.append(style);
    await mountInstallationPage({root,service,uninstaller,publicView:root.matches(SITE_ROOT),onInstalled:async configuration=>{
      try {
      CONFIG=configuration;
      const [{createSharePointExtensionRootsPort},{createSPJoomlaAdminApp}]=await Promise.all([
        import('../libraries/spjoomla/infrastructure/sharepoint-extension-roots.js'),
        import('../libraries/spjoomla/composition/createSPJoomlaAdminApp.js')
      ]);
      const [{createSharePointFileClient},{toSharePointFileTransport}]=await Promise.all([
        import('../libraries/vendor/spmiddle/sharepoint-files/src/files.js'),
        import('../libraries/spjoomla/infrastructure/sharepoint-media-folder.js')
      ]);
      const rootsPort=createSharePointExtensionRootsPort({...context,transport,
        mutationTransportFactory:guard=>createSharePointRestClient({webUrl:context.webUrl,fetchImpl:(url,init)=>{guard();return fetch(url,init);}}),
        fileClientFactory:({webUrl,root})=>{
          const client=createSharePointFileClient({transport:toSharePointFileTransport(createSharePointRestClient({webUrl:webUrl || '/'})),libraryPath:root.baseUrl});
          return {listFolders:client.listFoldersAll,downloadFile:client.downloadFile};
        }
      });
      const rootsMutationTransportFactory=guard=>createSharePointRestClient({webUrl:context.webUrl,fetchImpl:(url,init)=>{guard();return fetch(url,init);}});
      extensionRootsService=createSPJoomlaAdminApp({webUrl:context.webUrl,
        transportFactory:({webUrl})=>createSharePointRestClient({webUrl:webUrl || '/'}),
        repositoryMutationTransportFactory:guard=>createSharePointRestClient({webUrl:context.webUrl,fetchImpl:(url,init)=>{guard();return fetch(url,init);}}),
        lists: CONFIG.lists,
    ...(configuration.listPrefix !== undefined ? { listPrefix: configuration.listPrefix } : {}),
    extensionRootsPort:rootsPort,
        joomlaFileClientFactory:({webUrl,root})=>{
          const client=createSharePointFileClient({transport:toSharePointFileTransport(createSharePointRestClient({webUrl:webUrl || '/'})),libraryPath:root.baseUrl});
          return {listFolders:client.listFoldersAll,downloadFile:client.downloadFile};
        }
      }).extensionRootsService;
      const extensions=await extensionRootsService.inspect();
      if(extensions.status!=='ready')throw new TypeError('Configuração de extensões não pôde ser verificada.');
      const approved=extensions.configuration;
      CONFIG={...configuration,joomlaDiscoveryRoots:approved.joomlaDiscoveryRoots,moduleStyles:approved.moduleStyles,moduleStyleRevisions:approved.moduleStyleRevisions};
      style.remove();
      await (root.matches(ADMIN_ROOT)?mountAdmin(root):mountSite(root));
      layoutControllerRef?.refresh?.();
      } catch(error){if(layoutControllerRef){const index = layoutControllers.indexOf(layoutControllerRef);if(index>=0)layoutControllers.splice(index,1);layoutControllerRef.dispose?.();}throw error;}
    }});
}

const layoutControllers = [];

// Monta uma raiz com o próprio prepareMseLayout e a própria montagem; a falha
// isolada em uma raiz não impede as outras.
async function mountRoot(root) {
  let layoutController = null;
  try {
    if (!root) throw new TypeError('Contêiner do SPJOOMLA ausente.');
    // Links para outras páginas fazem carga completa: na navegação SPA do
    // SharePoint as raízes da página nova não seriam montadas.
    disableSpaInterception({ root });
    layoutController = await prepareMseLayout({ root, documentRef: document });
    // Voltar pelo navegador restaura a página do cache (bfcache): o layout não é
    // desfeito ao sair para o cache e é remedido ao voltar (bindMseLayoutLifecycle).
    if (layoutController) { layoutControllers.push(layoutController); bindMseLayoutLifecycle(globalThis, layoutControllers); }
    if (!CONFIG.lists) {
      await mountGenericInstallation(root, layoutController);
    } else {
      const extensions = extensionsForRoot(root);
      await (root.matches?.(ADMIN_ROOT) ? mountAdmin(root, extensions) : mountSite(root, extensions));
    }
    layoutController?.refresh();
  } catch (error) {
    if (layoutController) { const index = layoutControllers.indexOf(layoutController); if (index >= 0) layoutControllers.splice(index, 1); layoutController.dispose?.(); layoutController = null; }
    throw error;
  }
}

// Janela de montagem (8 s): toda raiz [data-spjoomla-site] da página recebe a
// própria montagem — inclusive as que aparecem depois — e a raiz do painel
// continua única. A falha de uma raiz nunca impede as outras.
const { run: runMountWindow } = createMountWindow({ documentRef: globalThis.document, timeoutMs: 8000 });
if (globalThis.document) await runMountWindow(mountRoot);
