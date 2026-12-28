import { createJoomlaDiscoveryService, sha256 } from './joomla-discovery.js';
import { packagePath } from './joomla-manifest.js';
import { createJoomlaExtensionInstaller, createJoomlaTemplateInstaller } from './joomla-extension-installer.js';
import { readExtensionZip } from './extension-zip-reader.js';

const INVENTORY = 'MANIFEST-SHA256.json';
const HOST_CONFIG = 'host-config.json';
const CONTENT_TYPES = Object.freeze({
  js: 'text/javascript', css: 'text/css', json: 'application/json', xml: 'application/xml',
  md: 'text/plain', txt: 'text/plain', png: 'image/png', jpg: 'image/jpeg',
  jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', woff: 'font/woff', woff2: 'font/woff2'
});
const PLAIN_FILENAMES = new Set(['LICENSE', 'COPYING', 'NOTICE', 'README']);

function contentType(path) {
  const name = path.split('/').at(-1);
  if (PLAIN_FILENAMES.has(name.toUpperCase())) return 'text/plain';
  const extension = name.includes('.') ? name.split('.').at(-1).toLowerCase() : '';
  if (!Object.hasOwn(CONTENT_TYPES, extension)) fail(`Tipo de arquivo não aceito na importação: ${name}.`);
  return CONTENT_TYPES[extension];
}

function fail(message) { throw new Error(message); }

function packageFiles(archive) {
  const inventories = [...archive.keys()].filter(name => name.split('/').at(-1) === INVENTORY);
  if (inventories.length !== 1) fail('O ZIP deve conter um único pacote com MANIFEST-SHA256.json.');
  const prefix = inventories[0].slice(0, -INVENTORY.length);
  const files = new Map();
  for (const [name, bytes] of archive) {
    if (!name.startsWith(prefix)) fail('O ZIP contém arquivos fora da pasta da extensão.');
    const path = packagePath(name.slice(prefix.length));
    if (!path.split('/').every(part => /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(part) && !part.endsWith('.'))) {
      fail('O ZIP contém um nome de arquivo incompatível com SiteAssets.');
    }
    files.set(path, bytes);
  }
  // Absolute URLs in a packaged host config describe manual publication.
  // The importer derives its own root and CSS bindings from verified bytes.
  files.delete(HOST_CONFIG);
  let inventory;
  try { inventory = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files.get(INVENTORY))); }
  catch { fail('Inventário JSON inválido.'); }
  if (!Array.isArray(inventory?.files)) fail('Inventário de extensão inválido.');
  const paths = new Set(inventory.files.map(file => file?.path));
  if (paths.size !== inventory.files.length || paths.has(INVENTORY) || files.size !== paths.size + 1) {
    fail('O conteúdo do ZIP diverge do inventário.');
  }
  for (const path of files.keys()) {
    if (path !== INVENTORY && !paths.has(path)) fail('O ZIP contém um arquivo fora do inventário.');
    contentType(path);
  }
  return files;
}

function memoryClient(files) {
  return {
    async listFolders({ folderPath }) {
      const prefix = folderPath ? `${folderPath}/` : '';
      const names = new Set();
      for (const path of files.keys()) {
        if (!path.startsWith(prefix)) continue;
        const remainder = path.slice(prefix.length);
        const slash = remainder.indexOf('/');
        if (slash > 0) names.add(remainder.slice(0, slash));
      }
      return { data: { value: Array.from(names, Name => ({ Name })) } };
    },
    async downloadFile({ folderPath, fileName }) {
      const data = files.get([folderPath, fileName].filter(Boolean).join('/'));
      if (!data) throw Object.assign(new Error('Arquivo ausente no pacote.'), { status: 404, code: 'not-found' });
      return { data };
    }
  };
}

const TYPE_ORDER = Object.freeze({ Component: 0, Module: 1, Template: 2 });

function assertSupportedEntries(entries) {
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.key)) fail(`O ZIP contém a chave ${entry.key} em mais de um item.`);
    seen.add(entry.key);
  }
  for (const entry of entries) {
    if (entry.status !== 'ready') fail(`O ZIP contém um item que não pôde ser verificado (${entry.key}): ${entry.error ?? entry.status}`);
    if (entry.type === 'Plugin') fail(`O ZIP contém um plugin (${entry.key}); a importação aceita apenas módulos, componentes e templates do site.`);
    if (!Object.hasOwn(TYPE_ORDER, entry.type)) fail(`O ZIP contém um item de tipo não suportado (${entry.key}).`);
    if (entry.type === 'Template' && entry.client !== 'site') fail(`O ZIP contém um template de administração (${entry.key}); apenas templates do site são aceitos.`);
  }
}

// Deterministic install order: components, modules, templates; by key inside a type.
const byInstallOrder = (a, b) => TYPE_ORDER[a.descriptor.type] - TYPE_ORDER[b.descriptor.type]
  || (a.descriptor.key < b.descriptor.key ? -1 : a.descriptor.key > b.descriptor.key ? 1 : 0);

async function inspectPackage(root, files, isCurrent) {
  const discovery = createJoomlaDiscoveryService({ roots: [{ ...root, files }] });
  const report = await discovery.scanReport();
  if (!report.complete || !report.entries.length) fail('O ZIP deve conter ao menos um módulo, componente ou template XML verificável.');
  assertSupportedEntries(report.entries);
  const items = [];
  for (const candidate of report.entries) items.push({ candidate, descriptor: await discovery.verify(candidate, { isCurrent }) });
  return { discovery, items: items.sort(byInstallOrder) };
}

function installedMetadata(row) {
  try { return JSON.parse(row.manifestJson || '{}')?.spJoomla; } catch { return undefined; }
}

const itemSummary = ({ descriptor }, row) => ({ type: descriptor.type, key: descriptor.key, title: row?.title ?? descriptor.title });

function importResult(rows) {
  return { row: rows[0].row, existing: rows.every(item => item.existing), rows };
}

export function createExtensionImportService({ libraryPath, roots, storage, admin, repositories, assertAtomicKey, supportsComponents } = {}) {
  let busy = false;

  // existing = identical package already registered; anything else with the same key is a conflict.
  async function classify(items, inventoryHash) {
    const extensionRows = items.some(({ descriptor }) => descriptor.type !== 'Template') ? await admin.extensions.list() : [];
    const templateRows = items.some(({ descriptor }) => descriptor.type === 'Template') ? await admin.templates.list() : [];
    return items.map(item => {
      const { descriptor, candidate } = item;
      if (descriptor.type === 'Template') {
        const row = templateRows.find(entry => entry.key === descriptor.key);
        if (!row) return { item, row: null, existing: false };
        if (row.entryPointUrl === descriptor.entryPointUrl) return { item, row, existing: true };
        fail(`O template ${descriptor.key} já está instalado em outra revisão. Remova-o ou use a tela de revisão de template. Nada foi instalado.`);
      }
      const row = extensionRows.find(entry => entry.key === descriptor.key);
      if (!row) return { item, row: null, existing: false };
      const metadata = installedMetadata(row);
      if (row.type === descriptor.type && metadata?.inventoryHash === inventoryHash && metadata.fingerprint === candidate.fingerprint) {
        return { item, row, existing: true };
      }
      fail(`Já existe outra revisão da extensão ${descriptor.key}. Use o fluxo de atualização. Nada foi instalado.`);
    });
  }

  async function install(zip, { isCurrent = () => true } = {}) {
    if (busy) fail('Já há uma importação em andamento.');
    busy = true;
    const current = () => { if (isCurrent() !== true) fail('A tela de importação foi encerrada.'); };
    try {
      const files = packageFiles(await readExtensionZip(zip));
      const inventoryHash = await sha256(files.get(INVENTORY));
      const root = {
        id: `zip-${inventoryHash}`, baseUrl: `${libraryPath}/extension-packages/${inventoryHash}`,
        inventoryHash, immutable: true, discover: true
      };
      const local = await inspectPackage(root, memoryClient(files), isCurrent);
      if (!supportsComponents && local.items.some(({ descriptor }) => descriptor.type === 'Component')) fail('A instalação não suporta o tipo Component.');
      const hasTemplate = local.items.some(({ descriptor }) => descriptor.type === 'Template');
      if (hasTemplate && (!admin?.templates || admin.templates.available === false
        || typeof admin.templates.list !== 'function' || typeof admin.templates.create !== 'function')) {
        fail('O ZIP contém um template, mas o cadastro de templates não está disponível neste host. Nada foi instalado.');
      }
      const snapshot = await roots.inspect({ isCurrent });
      if (snapshot.status !== 'ready') fail(snapshot.message);
      const existingRoot = snapshot.configuration.joomlaDiscoveryRoots.find(item => item.id === root.id);
      // Classify every item before the first write: a conflict must leave no trace.
      const plan = await classify(local.items, inventoryHash);
      const allExisting = plan.every(entry => entry.existing);
      if (!allExisting && existingRoot && (!existingRoot.discover || existingRoot.baseUrl.replace(/\/$/, '') !== root.baseUrl || existingRoot.inventoryHash !== inventoryHash)) {
        fail('A raiz existente está divergente ou desativada na descoberta.');
      }
      if (plan.some(entry => !entry.existing && entry.item.descriptor.type !== 'Template') && await assertAtomicKey() !== true) {
        fail('A unicidade das chaves das extensões não foi confirmada.');
      }
      current();
      await storage.publish(root, [...files].map(([path, bytes]) => ({
        path, bytes, contentType: contentType(path)
      })), { isCurrent });
      current();
      const remote = await inspectPackage(root, storage.fileClient(root), isCurrent);
      const remoteByKey = new Map(remote.items.map(item => [item.descriptor.key, item]));
      for (const { descriptor } of local.items) {
        const published = remoteByKey.get(descriptor.key)?.descriptor;
        if (remoteByKey.size !== local.items.length || published?.type !== descriptor.type || published.entryPointUrl !== descriptor.entryPointUrl) {
          fail('O pacote publicado diverge do conteúdo do ZIP.');
        }
      }
      // Re-import repairs and verifies package bytes without changing registered state.
      if (allExisting) return importResult(plan.map(entry => ({ ...itemSummary(entry.item, entry.row), existing: true, row: entry.row })));
      const input = { joomlaDiscoveryRoots: [root], moduleStyles: {}, moduleStyleRevisions: {} };
      for (const { descriptor } of local.items) {
        if (descriptor.type !== 'Module') continue;
        const styles = [...descriptor.styles];
        input.moduleStyles[descriptor.key] = styles;
        input.moduleStyleRevisions[descriptor.key] = { [descriptor.entryPointUrl]: styles };
      }
      const approved = await roots.add({ input, expectedETag: snapshot.etag, confirm: true, isCurrent });
      if (approved.status !== 'ready') fail(approved.message);
      current();
      let extensionInstaller, templateInstaller;
      const rows = [];
      for (const entry of plan) {
        const { descriptor } = entry.item;
        if (entry.existing) { rows.push({ ...itemSummary(entry.item, entry.row), existing: true, row: entry.row }); continue; }
        const published = remoteByKey.get(descriptor.key);
        try {
          current();
          let row;
          if (descriptor.type === 'Template') {
            templateInstaller ??= createJoomlaTemplateInstaller({ discovery: remote.discovery, admin, enabled: false });
            row = await templateInstaller.install(published.candidate, { isCurrent });
          } else {
            extensionInstaller ??= createJoomlaExtensionInstaller({ discovery: remote.discovery, admin, repositories, assertAtomicKey });
            row = await extensionInstaller.install(published.candidate, { isCurrent });
          }
          rows.push({ ...itemSummary(entry.item, row), existing: false, row });
        } catch (error) {
          const done = rows.filter(item => !item.existing);
          if (!done.length) throw error;
          throw new Error(`A importação parou em ${descriptor.key}: ${error.message} Já instalados nesta importação: ${done.map(item => item.key).join(', ')}. Importe o mesmo ZIP novamente para retomar; os itens já instalados serão reportados como existentes.`, { cause: error });
        }
      }
      return importResult(rows);
    } finally { busy = false; }
  }
  return Object.freeze({ install });
}
