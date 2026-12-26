/*
 * Composição real do painel administrativo do SPJOOMLA — estende
 * createSPJoomlaSharePointApp (composição base de leitura, inalterada)
 * com o serviço CRUD administrativo (admin-service.js) e, quando as
 * respectivas factories são informadas, o serviço de descoberta de
 * extensões (extension-discovery-service.js) e o serviço de upload de
 * imagens do editor (media-upload-service.js).
 *
 * Mantida separada de createSPJoomlaSharePointApp.js de propósito: o
 * app público (src/index.js, bootstrap real já publicado) nunca precisa
 * do admin-service nem do createSharePointFileClient — só quem monta o
 * painel administrativo (src/administrator/components/com_spjoomla/) importa este módulo.
 *
 * `extensionsFileClientFactory`, quando informado, é uma função
 * `({ webUrl }) => fileClient` compatível com createSharePointFileClient
 * do SPMIDDLE (pacote sharepoint-files), já apontada para a pasta de
 * releases onde EXTENSIONS_FOLDER vive — esta composição não decide
 * libraryPath/credencial, apenas injeta o resultado no serviço de
 * descoberta. Sem essa factory, `discovery` fica `null` e o painel
 * "Extensões" deve ocultar a ação "Descobrir" (mas continua permitindo
 * listar/ativar/desativar o que já está registrado).
 */
import { createSPJoomlaSharePointApp, reconcileRootActiveUsage, commitRootActiveUsage, attachAdminRootsService } from './createSPJoomlaSharePointApp.js';
import { createAdminService } from '../application/admin-service.js';
import { createExtensionDiscoveryService } from '../application/extension-discovery-service.js';
import { createMediaUploadService } from '../application/media-upload-service.js';
import { createTemplateDiscoveryService } from '../application/extension-discovery-service.js';
import { createJoomlaDiscoveryService } from '../application/joomla-discovery.js';
import { createJoomlaExtensionInstaller } from '../application/joomla-extension-installer.js';
import { createAdminPluginsRuntime } from '../application/admin-plugins.js';
import { createSampleDataService } from '../application/sample-data-service.js';
import { createTemplateRevisionService } from '../application/template-revision-service.js';
import { assertJoomlaPackageAssets } from '../application/joomla-package-assets.js';
import { createSharePointItemVersionsPort } from '../infrastructure/sharepoint-item-versions.js';
import { createComponentStorageService } from '../application/component-storage-service.js';
import { createSharePointComponentStoragePort } from '../infrastructure/sharepoint-component-storage.js';

function validArticleVersionsListPath(value) {
  return typeof value === 'string' && value.startsWith('lists/') && !value.endsWith('/')
    && !/[?#\\\u0000-\u0020\u007f]/.test(value) && !/%2f|%5c|%2e/i.test(value)
    && value.split('/').every(part => part && part !== '.' && part !== '..' && /^[A-Za-z0-9_'().-]+$/.test(part));
}

/*
 * `mediaFileClientFactory`, quando informado, segue o MESMO padrão de
 * `extensionsFileClientFactory` acima: `({ webUrl }) => fileClient`
 * compatível com createSharePointFileClient, já apontado para a pasta
 * de uploads real de imagens do TinyMCE (MEDIA_FOLDER, ver
 * application/media-upload-service.js). Sem essa factory, `media`
 * fica `null` e `attachRichTextEditor` nunca recebe um
 * `imageUploadHandler` — o TinyMCE então rejeita a inserção de
 * imagem na origem (ver src/administrator/components/com_spjoomla/editor.js), nunca insere um
 * `data:` URI inline.
 */
export function createSPJoomlaAdminApp({ extensionsFileClientFactory, mediaFileClientFactory, templateRevisionFileClientFactory, extensionMigrationJournalFactory, componentStorageJournalFactory, componentOwnershipStore, pluginManager, importModule, sampleDataPackageLoader, sampleDataJournalStore, moduleLayoutColumn, extensionTypeColumn, extensionStorageColumn,
  joomlaDiscoveryRoots = [], joomlaFileClientFactory, assertAtomicExtensionKey, approvedPackageAssets, extensionRootsPort, rootJournalStorage, rootReplacementJournal, ...appOptions } = {}) {
  const app = createSPJoomlaSharePointApp({ ...appOptions, extensionRootsPort, ...(moduleLayoutColumn !== undefined ? { moduleLayoutColumn } : {}), ...(extensionTypeColumn !== undefined ? { extensionTypeColumn } : {}), ...(extensionStorageColumn !== undefined ? { extensionStorageColumn } : {}), rootJournalStorage, rootReplacementJournal });
  const articleSource = app.dataSources.registry.get('articles');
  // listPath is the registry's REST-relative route (not a physical URL).
  // Pass it through unchanged only when it meets the versions port's route
  // contract; unsupported/malformed references leave history unavailable.
  const articleListReference = articleSource?.listId !== undefined
    ? { listId: articleSource.listId }
    : validArticleVersionsListPath(articleSource?.listPath) ? { listPath: articleSource.listPath } : null;
  const articleVersionsPort = app.repositories.articles && articleListReference
    ? createSharePointItemVersionsPort({
        transport: app.dataSources.getTransport('articles'),
        webUrl: appOptions.webUrl,
        ...articleListReference
      })
    : null;
  // An explicitly injected manager (including null to opt out) has precedence;
  // never load persisted plugins into a caller-owned/public manager. Deliberate
  // omission of lists.extensions keeps legacy partial compositions plugin-free;
  // a CONFIGURED catalog that fails to load must instead block article saves.
  let admin;
  const adminPlugins = pluginManager === undefined && app.repositories.extensions
    ? createAdminPluginsRuntime({ importModule, getPlugins: () => admin.extensions.list() }) : null;
  admin = createAdminService(app.repositories, {
    pluginManager: adminPlugins ?? pluginManager,
    initialSiteConfig: appOptions.config,
    /*
     * R-01 aditivo: `moduleLayoutColumn` é a PROVA EXPLÍCITA de readback
     * compatível da coluna ModuleLayout (a montagem confirmou nome interno/
     * tipo texto/não obrigatoriedade após inspeção — frente schema/
     * provisionamento). Omitido por padrão: fail-closed no painel. Nunca é
     * deduzido aqui; a composição que provisionou RELEU e confirma antes
     * de ativar o seletor (seletor/gravação exigem a prova, qualquer que
     * seja o estado da linha).
     */
    ...(moduleLayoutColumn !== undefined ? { moduleLayoutColumn } : {}),
    ...(articleVersionsPort ? { articleVersionsPort } : {})
  });
  const fileClient = typeof extensionsFileClientFactory === 'function' ? extensionsFileClientFactory({ webUrl: appOptions.webUrl }) : null;
  const legacy = fileClient ? createExtensionDiscoveryService(fileClient) : null;
  if (!Array.isArray(joomlaDiscoveryRoots)) throw new TypeError('joomlaDiscoveryRoots deve ser uma lista.');
  if (joomlaDiscoveryRoots.length && typeof joomlaFileClientFactory !== 'function') throw new TypeError('Raizes XML requerem joomlaFileClientFactory.');
  const xmlDiscovery = joomlaDiscoveryRoots.length ? createJoomlaDiscoveryService({ legacy,
    roots: joomlaDiscoveryRoots.map((root) => ({ ...root, files: joomlaFileClientFactory({ webUrl: appOptions.webUrl, root }) })) }) : legacy;
  const discovery = xmlDiscovery && approvedPackageAssets ? Object.freeze({ ...xmlDiscovery,
    async verify(candidate, options) { const descriptor=await xmlDiscovery.verify(candidate,options);assertJoomlaPackageAssets(approvedPackageAssets,[descriptor]);return descriptor; },
    async verifyRevision(metadata, options) { const descriptor=await xmlDiscovery.verifyRevision(metadata,options);assertJoomlaPackageAssets(approvedPackageAssets,[descriptor]);return descriptor; }
  }) : xmlDiscovery;
  const templates = fileClient ? createTemplateDiscoveryService(fileClient) : null;
  // Explicit port, separate from discovery/upload: missing dependencies fail
  // closed in prepare(), without fallback to a writer or automatic I/O.
  const templateRevision = createTemplateRevisionService({ admin, repositories: app.repositories, webUrl: appOptions.webUrl,
    files: typeof templateRevisionFileClientFactory === 'function' ? templateRevisionFileClientFactory({ webUrl: appOptions.webUrl }) : null });
  const installer = joomlaDiscoveryRoots.length ? createJoomlaExtensionInstaller({ discovery, admin, repositories: app.repositories, assertAtomicKey: assertAtomicExtensionKey }) : null;
  const discoveryWithTemplates = discovery ? Object.freeze({ ...discovery, templates, ...(installer ? { installer } : {}) }) : null;
  const media = typeof mediaFileClientFactory === 'function'
    ? createMediaUploadService(mediaFileClientFactory({ webUrl: appOptions.webUrl }))
    : null;
  const sampleData = createSampleDataService({ adminService: admin, loadPackage: sampleDataPackageLoader, journalStore: sampleDataJournalStore });
  const transportFactory = appOptions.transportFactory, repositoryMutationTransportFactory = appOptions.repositoryMutationTransportFactory;
  const componentStorageDepends = typeof transportFactory === 'function' && app.repositories.extensions && typeof componentStorageJournalFactory === 'function';
  const componentStoragePort = componentStorageDepends
    ? createSharePointComponentStoragePort({
        transport: transportFactory({ webUrl: appOptions.webUrl }),
        webUrl: appOptions.webUrl,
        ...(typeof repositoryMutationTransportFactory === 'function' ? { mutationTransportFactory: repositoryMutationTransportFactory } : {})
      })
    : null;
  /*
   * Assistente de preparação de armazenamento (Ordem A fase 2): montado
   * SOMENTE quando a composição tem transporte + repository de extensões
   * com ETag e a factory de journal durável (component-storage/<key>.json,
   * mesma forma do journal de migrações). A gravacão de vínculos continua
   * exigindo a prova extensionStorageColumn (write-guard do repository);
   * sem transpor as dependências, `componentStorage` fica null e o painel
   * mostra estado honesto (o restante segue funcional).
   */
  const componentStorage = componentStorageDepends
    ? createComponentStorageService({
        storagePort: componentStoragePort,
        ownershipStore: componentOwnershipStore,
        storageWritable: extensionStorageColumn === true,
        ensureManageLists: (options = {}) => componentStoragePort.ensureManageLists(options),
        extensions: app.repositories.extensions,
        getComponentRow: async (extensionKey) => {
          const rows = await admin.extensions.list();
          const matches = rows.filter((row) => row.type === 'Component' && row.key === extensionKey);
          if (matches.length !== 1) return null;
          const row = await admin.extensions.get(matches[0].id);
          return row && row.id === matches[0].id && row.type === 'Component' && row.key === extensionKey && typeof row.etag === 'string' && row.etag.trim() && row.etag.trim() !== '*' ? row : null;
        },
        journalStoreFor: (extensionKey) => componentStorageJournalFactory(extensionKey)
      })
    : null;
  // Shared injectable port: roots.service owns FIFO; this adapter only knows
  // installed records and verified package readers, never eviction policy.
  const rootActiveUsage = Object.freeze({
    prepare: async (plan, options) => {
      if (typeof joomlaFileClientFactory !== 'function') throw new Error(`Raiz ${plan.evicted[0]?.id} em uso pela extensão instalada; nenhuma raiz remanescente verificável.`);
      return reconcileRootActiveUsage({ admin, fileClientFactory: joomlaFileClientFactory, webUrl: appOptions.webUrl }, plan, options);
    },
    commitRepoint: (plan, options) => commitRootActiveUsage({ admin }, plan, options)
  });
  const extensionRootsService = attachAdminRootsService({ rootsRuntime: app.rootsRuntime, activeUsage: rootActiveUsage });
  return Object.freeze({ ...app, admin, articleVersionsPort, adminPlugins, discovery: discoveryWithTemplates, templates, templateRevision, media, sampleData,
    rootActiveUsage, extensionRootsService,
    componentStorage, componentOwnershipStore: componentOwnershipStore ?? null,
    repositories: app.repositories, extensionMigrationJournalFactory: extensionMigrationJournalFactory ?? null });
}
