/* Generic, creation-only installation. No host, transport, DOM or editorial I/O.
 * A persisted intent without a durable receipt is deliberately never replayed.
 */
import { DEFAULT_LIST_PREFIX, LEGACY_LIST_PREFIX, isValidListPrefix, listTitlesFor } from '../infrastructure/spmiddle-schemas.js';

export const INSTALLATION_DOMAINS = Object.freeze(['categories', 'tags', 'articles', 'menu', 'extensions', 'templates', 'moduleInstances', 'siteConfig']);
const FORMAT = 'spjoomla-installation-v1';
const JOURNAL_FORMAT = 'spjoomla-installation-journal-v1';
const STORE_LOCKS = new WeakSet(); // Same object/realm only; not a distributed lock.
const own = (value, key) => Object.hasOwn(value, key);
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);

class InstallationError extends Error {
  constructor(status, reason, message) { super(message); this.status = status; this.reason = reason; }
}
const fail = (reason, message = 'Dados de instalação inválidos.', status = 'blocked') => { throw new InstallationError(status, reason, message); };
const text = (value, limit, allowEmpty = false) => typeof value === 'string' && value.length <= limit && (allowEmpty || Boolean(value.trim())) && !/[\u0000-\u001f\u007f]/.test(value);
const strongETag = value => typeof value === 'string' && /^"[^"\u0000-\u001f\u007f]{1,200}"$/.test(value);

// Walk data descriptors, not properties: no getters, toJSON, callbacks, sparse
// arrays, symbols, cycles or exotic prototypes. Proxies are not a sandbox here.
function data(value, maxLength = 10000) {
  const seen = new Set(); let nodes = 0; let characters = 0;
  function walk(input, depth) {
    if (++nodes > 2000 || depth > 12) fail('invalid-data');
    if (input === null || typeof input === 'boolean') return input;
    if (typeof input === 'string') { characters += input.length; if (characters > maxLength) fail('invalid-data'); return input; }
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (!input || typeof input !== 'object' || seen.has(input)) fail('invalid-data');
    const array = Array.isArray(input); const prototype = Object.getPrototypeOf(input);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) fail('invalid-data');
    seen.add(input);
    const descriptors = Object.getOwnPropertyDescriptors(input); const keys = Reflect.ownKeys(descriptors);
    if (keys.some(key => typeof key !== 'string') || keys.length > 1000) fail('invalid-data');
    const result = array ? [] : {};
    if (array && (input.length > 1000 || keys.length !== input.length + 1)) fail('invalid-data');
    for (const key of keys) {
      if (array && key === 'length') continue;
      const descriptor = descriptors[key];
      if (!descriptor.enumerable || !own(descriptor, 'value') || ['__proto__', 'constructor', 'prototype', 'toJSON'].includes(key) || array && !/^(0|[1-9]\d*)$/.test(key)) fail('invalid-data');
      Object.defineProperty(result, key, { value: walk(descriptor.value, depth + 1), enumerable: true, writable: true, configurable: true });
    }
    seen.delete(input); return result;
  }
  const result = walk(value, 0);
  if (canonical(result).length > maxLength) fail('invalid-data');
  return result;
}
function keys(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || required.some(key => !own(value, key)) || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) fail('invalid-schema');
}
function path(value) {
  if (!text(value, 1000) || value[0] !== '/' || value.includes('//') || /[\\?#%:'"<>\u0000-\u0020\u007f]/.test(value) || value.split('/').some(part => part === '.' || part === '..') || value !== '/' && value.endsWith('/')) fail('invalid-context');
  return value;
}
function context(port) {
  const webUrl = path(port.webUrl); const libraryPath = path(port.libraryPath);
  if (libraryPath === webUrl || webUrl !== '/' && !libraryPath.startsWith(`${webUrl}/`)) fail('invalid-context');
  return { webUrl, libraryPath };
}
function settings(raw) {
  const value = data(raw);
  keys(value, ['siteName'], ['siteDescription', 'timezone', 'language', 'pageSize']);
  if (!text(value.siteName, 200) || own(value, 'siteDescription') && !text(value.siteDescription, 2000, true)) fail('invalid-settings');
  if (own(value, 'timezone') && typeof value.timezone !== 'string' || own(value, 'language') && typeof value.language !== 'string' || own(value, 'pageSize') && typeof value.pageSize !== 'number') fail('invalid-settings');
  const timezone = value.timezone ?? 'UTC';
  if (!text(timezone, 100)) fail('invalid-settings');
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { fail('invalid-settings'); }
  const language = value.language ?? 'pt-BR'; const pageSize = value.pageSize ?? 10;
  if (!text(language, 35) || !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(language) || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50) fail('invalid-settings');
  return { siteName: value.siteName.trim(), siteDescription: value.siteDescription ?? '', timezone, language, pageSize };
}
const initialSite = value => ({ ...value, templateKey: 'cassiopeia', homeView: 'featured', homeCategory: '', offline: false, offlineMessage: '' });
function validateConfiguration(value, ctx, lists, prefix) {
  keys(value, ['format', 'webUrl', 'libraryPath', 'lists', 'initialSite', 'joomlaDiscoveryRoots', 'moduleStyles', 'moduleStyleRevisions', 'state'], ['listPrefix']);
  if (value.format !== FORMAT || value.state !== 'installed' || value.webUrl !== ctx.webUrl || value.libraryPath !== ctx.libraryPath) fail('configuration-conflict');
  if (own(value, 'listPrefix') && !isValidListPrefix(value.listPrefix) || (value.listPrefix ?? LEGACY_LIST_PREFIX) !== prefix) fail('configuration-conflict');
  keys(value.lists, INSTALLATION_DOMAINS);
  for (const domain of INSTALLATION_DOMAINS) {
    keys(value.lists[domain], ['listId']);
    const entry = lists.find(list => list.domain === domain);
    // An absent list (interrupted uninstall) is reported by assessment, not rejected here.
    if (value.lists[domain].listId !== entry.id && entry.exists !== false) fail('configuration-conflict');
  }
  keys(value.initialSite, ['siteName', 'siteDescription', 'timezone', 'language', 'pageSize', 'templateKey', 'homeView', 'homeCategory', 'offline', 'offlineMessage']);
  const selected = Object.fromEntries(['siteName', 'siteDescription', 'timezone', 'language', 'pageSize'].map(key => [key, value.initialSite[key]]));
  if (canonical(value.initialSite) !== canonical(initialSite(settings(selected)))) fail('configuration-conflict');
  if (!Array.isArray(value.joomlaDiscoveryRoots) || value.joomlaDiscoveryRoots.length) fail('configuration-conflict');
  for (const field of ['moduleStyles', 'moduleStyleRevisions']) if (!value[field] || typeof value[field] !== 'object' || Array.isArray(value[field]) || Object.keys(value[field]).length) fail('configuration-conflict');
  return value;
}
function listReport(list, verify = false, titles) {
  keys(list, verify ? ['id', 'fingerprint', 'compatible', 'empty', 'itemCount'] : ['domain', 'title', 'id', 'exists', 'compatible', 'empty', 'itemCount', 'issues', 'fingerprint'], verify ? ['etag', 'domain', 'title', 'exists', 'issues'] : ['etag']);
  if (!text(list.fingerprint, 512) || typeof list.compatible !== 'boolean' || typeof list.empty !== 'boolean' || !Number.isSafeInteger(list.itemCount) || list.itemCount < 0 || list.empty !== (list.itemCount === 0)) fail('invalid-list-report');
  if (verify || list.exists === true) { if (!text(list.id, 200)) fail('invalid-list-report'); }
  else if (list.exists !== false || list.id !== null || !list.empty) fail('invalid-list-report');
  if (!verify && (!INSTALLATION_DOMAINS.includes(list.domain) || list.title !== titles[list.domain] || !Array.isArray(list.issues) || list.issues.length > 30 || list.issues.some(issue => !text(issue, 500)) || list.compatible && list.issues.length)) fail('invalid-list-report');
  if (verify && (own(list, 'exists') && list.exists !== true || own(list, 'issues') && (!Array.isArray(list.issues) || list.issues.length))) fail('invalid-list-report');
  return list;
}
function snapshot(raw, ctx, scope) {
  const value = data(raw, 30000);
  keys(value, ['lists', 'configuration', 'configurationETag', 'configurationExists']);
  if (!Array.isArray(value.lists) || value.lists.length !== 8) fail('incomplete-list-report');
  value.lists.forEach(list => listReport(list, false, scope.titles));
  if (new Set(value.lists.map(list => list.domain)).size !== 8 || new Set(value.lists.filter(list => list.exists).map(list => list.id)).size !== value.lists.filter(list => list.exists).length) fail('duplicate-list-report');
  value.lists.sort((a, b) => INSTALLATION_DOMAINS.indexOf(a.domain) - INSTALLATION_DOMAINS.indexOf(b.domain));
  if (value.configurationExists === false) {
    if (value.configuration !== null || value.configurationETag !== null) fail('configuration-conflict');
  } else if (value.configurationExists === true && strongETag(value.configurationETag)) validateConfiguration(value.configuration, ctx, value.lists, scope.prefix);
  else fail('configuration-conflict');
  return value;
}
function journal(raw, ctx, prefix) {
  if (raw === null) return null;
  const value = data(raw);
  keys(value, ['format', 'webUrl', 'libraryPath', 'settings', 'receipts', 'pending', 'configurationReceipt'], ['listPrefix', 'adopted']);
  if (own(value, 'adopted') && value.adopted !== true) fail('journal-conflict');
  if (own(value, 'listPrefix') && !isValidListPrefix(value.listPrefix) || (value.listPrefix ?? LEGACY_LIST_PREFIX) !== prefix) fail('journal-conflict');
  if (value.format !== JOURNAL_FORMAT || value.webUrl !== ctx.webUrl || value.libraryPath !== ctx.libraryPath || canonical(value.settings) !== canonical(settings(value.settings)) || !Array.isArray(value.receipts) || value.receipts.length > 8) fail('journal-conflict');
  value.receipts.forEach((receipt, index) => {
    keys(receipt, ['domain', 'id', 'fingerprint']);
    if (receipt.domain !== INSTALLATION_DOMAINS[index] || !text(receipt.id, 200) || !text(receipt.fingerprint, 512)) fail('journal-conflict');
  });
  if (new Set(value.receipts.map(receipt => receipt.id)).size !== value.receipts.length) fail('journal-conflict');
  if (value.pending !== null) {
    keys(value.pending, ['kind'], ['domain']);
    if (value.pending.kind === 'list' ? value.pending.domain !== INSTALLATION_DOMAINS[value.receipts.length] || value.receipts.length === 8 : value.pending.kind !== 'configuration' || own(value.pending, 'domain') || value.receipts.length !== 8) fail('journal-conflict');
  }
  if (value.configurationReceipt !== null) {
    keys(value.configurationReceipt, ['etag', 'configuration']);
    if (!strongETag(value.configurationReceipt.etag) || value.receipts.length !== 8 || value.pending !== null) fail('journal-conflict');
    validateConfiguration(value.configurationReceipt.configuration, ctx, value.receipts, prefix);
  }
  return value;
}
function receiptsMatch(record, lists) {
  return record.receipts.length === 8 && record.receipts.every(receipt => {
    const list = lists.find(entry => entry.domain === receipt.domain);
    return list.exists && list.id === receipt.id && list.fingerprint === receipt.fingerprint;
  });
}
const EXISTING_LISTS_MESSAGE = 'Já existem listas com este prefixo. Reaproveite o conjunto existente (quando compatível) ou informe outro prefixo para criar do zero; nada é adotado, renomeado ou apagado sem a sua escolha.';
function adoptionIntact(loaded, record) {
  return !loaded.view.configurationExists && loaded.view.lists.every((list, index) => list.exists && list.compatible && !list.issues.length && list.id === record.receipts[index].id && list.fingerprint === record.receipts[index].fingerprint);
}
function assessment(view, record, adopt = false) {
  const lists = view.lists;
  if (record?.adopted && !record.configurationReceipt) return { status: 'partial', reason: 'adoption-interrupted', canResume: false, canDiscardJournal: true, message: 'A adoção de listas existentes foi interrompida antes de concluir. Nenhuma lista foi criada, renomeada ou apagada: descarte o registro local para inspecionar novamente.' };
  if (record?.pending) return { status: 'partial', reason: 'uncertain-write', canResume: false, message: 'Uma intenção não tem recibo durável. Reconciliação manual necessária; nenhuma escrita será repetida.' };
  if (lists.some(list => list.exists && (!list.compatible || list.issues.length))) return { status: 'blocked', reason: 'incompatible-list', canResume: false, message: adopt ? 'Este conjunto não pode ser reaproveitado: uma lista existente não atende ao contrato do esquema atual. Nada foi alterado.' : 'Uma lista existente não atende ao contrato estrito.' };
  // Adoption is an explicit choice of one prefix; a journal only gets in the way when it does not describe these exact lists.
  if (adopt && !view.configurationExists && (!record || receiptsMatch(record, lists))) {
    const missing = lists.filter(list => !list.exists).map(list => list.title);
    if (missing.length) return { status: 'blocked', reason: 'adoption-incomplete', canResume: false, canAdopt: false, missingLists: missing, message: `Este conjunto não pode ser reaproveitado: faltam ${missing.join(', ')}. Nada será criado, renomeado ou apagado.` };
    return { status: 'ready', reason: 'adoptable', mode: 'adopt', canResume: false, canAdopt: true, message: 'As oito listas existem e são compatíveis com o esquema atual. Reaproveitá-las grava um novo installation.json apontando para os seus GUIDs; nada é criado, renomeado ou apagado.' };
  }
  if (record) {
    // Journal proven obsolete: nothing of it exists on the site any more (lists and installation.json are gone).
    if (record.receipts.length && !view.configurationExists && lists.every(list => !list.exists)) return { status: 'blocked', reason: 'stale-journal', canResume: false, canDiscardJournal: true, message: 'O registro local desta instalação (neste navegador) está obsoleto: as listas e o arquivo de configuração não existem mais no site. Descarte o registro local para instalar novamente; nada será apagado no SharePoint.' };
    const mismatch = record.receipts.some(receipt => {
      const list = lists.find(entry => entry.domain === receipt.domain);
      return !list.exists || list.id !== receipt.id || list.fingerprint !== receipt.fingerprint;
    });
    if (mismatch) return { status: 'blocked', reason: 'receipt-conflict', canResume: false, ...(record.configurationReceipt && view.configurationExists ? { canFinishUninstall: true } : {}), message: record.configurationReceipt && view.configurationExists ? 'Listas ausentes ou alteradas em relação ao recibo de uma instalação concluída. Se a desinstalação foi interrompida, conclua-a abaixo.' : 'Identidade ou campos de uma lista divergiram do recibo.' };
  }
  if (view.configurationExists) {
    if (lists.some(list => !list.exists) || record && (!record.configurationReceipt || record.configurationReceipt.etag !== view.configurationETag || canonical(record.configurationReceipt.configuration) !== canonical(view.configuration))) return { status: 'blocked', reason: 'configuration-conflict', canResume: false, canFinishUninstall: lists.some(list => !list.exists), message: lists.some(list => !list.exists) ? 'Há listas ausentes com o installation.json presente. Se a desinstalação foi interrompida, conclua-a abaixo.' : 'Configuração existente não corresponde ao estado comprovado.' };
    return { status: 'installed', reason: 'installed', canResume: false, message: 'Instalação e oito listas verificadas.', configuration: view.configuration };
  }
  // installation.json is gone while the lists (and a journal that describes them) remain: same choice as a fresh site.
  if (record?.configurationReceipt) return { status: 'blocked', reason: 'existing-lists', canResume: false, message: EXISTING_LISTS_MESSAGE };
  if (record) {
    if (lists.some((list, index) => index < record.receipts.length ? !list.empty : list.exists)) return { status: 'blocked', reason: 'foreign-state', canResume: false, message: 'Conteúdo ou listas não comprovadas impedem a retomada.' };
    return { status: 'partial', reason: 'resumable-prefix', canResume: true, message: 'Somente o sufixo ausente pode ser criado com os recibos existentes.' };
  }
  return lists.every(list => !list.exists) ? { status: 'ready', reason: 'all-absent', canResume: false, message: 'As oito listas e a configuração estão ausentes. Confirmação explícita necessária.' } : { status: 'blocked', reason: 'existing-lists', canResume: false, message: EXISTING_LISTS_MESSAGE };
}

/** Trusted port: inspect/provisionList/verifyList/writeConfiguration + paths.
 * Trusted journalStore: read()/write(data), durable readback required.
 * Optional locks.withLock(operation) must exclude the entire operation for this
 * destination; only the lock provider may claim cross-session exclusion.
 * Prefixo das listas: `portFactory(prefix)` devolve a porta do prefixo escolhido
 * (sem I/O); um `port` fixo atende somente ao seu `listPrefix` (padrão legado).
 * Journal/configuração já persistidos determinam o prefixo; o valor pedido que
 * divergir é bloqueado, nunca aplicado.
 */
export function createInstallationService({ port, portFactory, journalStore, locks, preflight } = {}) {
  let lastPlan = null;
  if (portFactory !== undefined && typeof portFactory !== 'function') throw new TypeError('portFactory deve ser uma função.');
  const fixedPrefix = port && typeof port === 'object' && isValidListPrefix(port.listPrefix) ? port.listPrefix : LEGACY_LIST_PREFIX;
  const prefixConflict = (persisted, requested) => { const error = new InstallationError('blocked', 'prefix-conflict', `Esta instalação já usa o prefixo "${persisted}". O prefixo "${requested}" não pode ser aplicado; mantenha "${persisted}" ou reinicie a tentativa antes de escolher outro.`); error.listPrefix = persisted; return error; };
  function scopeFor(prefix) {
    let scopePort = port;
    if (portFactory) {
      try { scopePort = portFactory(prefix); } catch { fail('port-unavailable', 'Ports de instalação ou journal indisponíveis.', 'unavailable'); }
      if (scopePort && scopePort.listPrefix !== undefined && scopePort.listPrefix !== prefix) fail('port-unavailable', 'Port de instalação não corresponde ao prefixo escolhido.', 'unavailable');
    } else if (prefix !== fixedPrefix) fail('prefix-unavailable', `Este destino só instala com o prefixo "${fixedPrefix}".`);
    return { port: scopePort, prefix, titles: listTitlesFor(prefix) };
  }
  async function prerequisites(isCurrent) {
    if (preflight === undefined) return { ok: true, checks: [] };
    if (typeof preflight !== 'function') fail('preflight-unavailable');
    current(isCurrent);
    const result = data(await preflight(), 20000); current(isCurrent);
    if (typeof result.ok !== 'boolean' || !Array.isArray(result.checks) || result.checks.length > 100 || result.checks.some(check => typeof check.name !== 'string' || typeof check.ok !== 'boolean' || typeof check.message !== 'string')) fail('preflight-unavailable');
    return result;
  }
  function resettable(loaded) {
    if (!loaded.record || loaded.record.adopted || loaded.view.configurationExists || loaded.record.configurationReceipt) return false;
    return loaded.view.lists.every(list => {
      if (!list.exists) return true;
      const receipt = loaded.record.receipts.find(entry => entry.domain === list.domain);
      return receipt && receipt.id === list.id && receipt.fingerprint === list.fingerprint && list.compatible && list.empty && !list.issues.length;
    });
  }
  const current = callback => { if (callback && callback() !== true) fail('stale', 'Operação cancelada após mudança de contexto.', 'unavailable'); };
  function available(scope, writing = false) {
    const target = scope.port;
    if (!target || typeof target.inspect !== 'function' || writing && (['provisionList', 'verifyList', 'writeConfiguration'].some(key => typeof target[key] !== 'function') || !journalStore || typeof journalStore.read !== 'function' || typeof journalStore.write !== 'function' || locks && typeof locks.withLock !== 'function')) fail('port-unavailable', 'Ports de instalação ou journal indisponíveis.', 'unavailable');
    if (journalStore != null && typeof journalStore.read !== 'function') fail('journal-unavailable', 'Journal existente não pode ser lido.', 'unavailable');
    return context(target);
  }
  // Prefix precedence: durable journal, then installation.json, then the request.
  function begin(writing = false) {
    const bootstrap = scopeFor(portFactory ? DEFAULT_LIST_PREFIX : fixedPrefix);
    return { bootstrap, ctx: available(bootstrap, writing) };
  }
  async function resolveScope(requested, isCurrent, { bootstrap, ctx } = begin()) {
    if (requested !== undefined && !isValidListPrefix(requested)) fail('invalid-prefix', 'Prefixo inválido: use de 2 a 20 letras ou números, começando por letra maiúscula (A-Z), sem espaços ou símbolos.');
    let persisted = null, completedJournalPrefix = null;
    if (journalStore != null) {
      current(isCurrent); const raw = await journalStore.read(); current(isCurrent);
      if (raw !== null) {
        const stored = raw && typeof raw === 'object' && !Array.isArray(raw) && own(raw, 'listPrefix') ? raw.listPrefix : LEGACY_LIST_PREFIX;
        if (!isValidListPrefix(stored)) fail('journal-conflict');
        // A journal of a COMPLETED installation only locks the prefix while installation.json exists.
        if (raw && typeof raw === 'object' && raw.configurationReceipt && typeof bootstrap.port.readConfiguration === 'function') completedJournalPrefix = stored;
        else persisted = stored;
      }
    }
    if (persisted === null && typeof bootstrap.port.readConfiguration === 'function') {
      current(isCurrent); const file = data(await bootstrap.port.readConfiguration(), 30000); current(isCurrent);
      if (file.configurationExists === true) {
        const stored = file.configuration && typeof file.configuration === 'object' && own(file.configuration, 'listPrefix') ? file.configuration.listPrefix : LEGACY_LIST_PREFIX;
        if (!isValidListPrefix(stored)) fail('configuration-conflict');
        persisted = stored;
      }
    }
    if (persisted !== null && requested !== undefined && requested !== persisted) throw prefixConflict(persisted, requested);
    return { ctx, bootstrap, scope: scopeFor(persisted ?? requested ?? completedJournalPrefix ?? (portFactory ? DEFAULT_LIST_PREFIX : fixedPrefix)), locked: persisted !== null };
  }
  // A completed installation's journal that belongs to ANOTHER prefix says nothing about this one.
  function journalFor(raw, ctx, prefix) {
    const foreign = raw && typeof raw === 'object' && !Array.isArray(raw) && raw.configurationReceipt && (own(raw, 'listPrefix') ? raw.listPrefix : LEGACY_LIST_PREFIX) !== prefix;
    return foreign ? null : journal(raw, ctx, prefix);
  }
  async function loadWith(isCurrent, ctx, scope) {
    if (canonical(context(scope.port)) !== canonical(ctx)) fail('context-conflict');
    current(isCurrent); const record = journalStore == null ? null : journalFor(await journalStore.read(), ctx, scope.prefix);
    try {
      current(isCurrent); const view = snapshot(await scope.port.inspect(), ctx, scope); current(isCurrent);
      return { record, view };
    } catch (error) {
      if (!record?.pending) throw error;
      const uncertain = new InstallationError('partial', 'uncertain-write', 'Intenção sem recibo durável preservada; leitura indisponível ou conflitante não autoriza repetição.');
      uncertain.receiptPending = true; uncertain.settings = record.settings; uncertain.listPrefix = scope.prefix; throw uncertain;
    }
  }
  function reportWith(loaded, ctx, scope, adopt = false) {
    const result = assessment(loaded.view, loaded.record, adopt);
    const token = canonical({ format: FORMAT, ...ctx, listPrefix: scope.prefix, adopt, view: loaded.view, journal: loaded.record });
    const plan = { token, listPrefix: scope.prefix, adopt, lists: data(loaded.view.lists, 30000), domains: [...INSTALLATION_DOMAINS], remainingDomains: result.mode === 'adopt' ? [] : INSTALLATION_DOMAINS.slice(loaded.record?.receipts.length ?? 0) };
    const selected = loaded.record?.settings ?? (result.configuration ? settings(Object.fromEntries(['siteName', 'siteDescription', 'timezone', 'language', 'pageSize'].map(key => [key, result.configuration.initialSite[key]]))) : null);
    const canDiscardJournal = result.canDiscardJournal === true && typeof journalStore?.clear === 'function';
    const canReset = !canDiscardJournal && result.mode !== 'adopt' && resettable(loaded) && typeof journalStore?.clear === 'function' && (!loaded.view.lists.some(list => list.exists) || typeof scope.port.removeVerifiedEmptyList === 'function');
    return { ...result, canDiscardJournal, adopt, listPrefix: scope.prefix, prefixLocked: Boolean(loaded.view.configurationExists || loaded.record && !loaded.record.configurationReceipt), canReset, resetListCount: canReset ? loaded.view.lists.filter(list => list.exists).length : 0, receiptPending: Boolean(loaded.record?.pending), ...(selected ? { settings: data(selected) } : {}), summary: { listCount: 8, existingLists: loaded.view.lists.filter(list => list.exists).length, recordedLists: loaded.record?.receipts.length ?? 0 }, plan };
  }
  const errorResult = error => ({ status: error instanceof InstallationError ? error.status : 'unavailable', reason: error instanceof InstallationError ? error.reason : 'port-failure', message: error instanceof InstallationError ? error.message : Number.isInteger(error?.status) ? `O SharePoint recusou a operação (HTTP ${error.status}). Verifique permissões, conexão e os arquivos do pacote; nenhuma tentativa será repetida automaticamente.` : 'Não foi possível verificar ou persistir a instalação.', canResume: false, receiptPending: error instanceof InstallationError && error.receiptPending === true, ...(error instanceof InstallationError && error.settings ? { settings: data(error.settings) } : {}), ...(error instanceof InstallationError && error.listPrefix ? { listPrefix: error.listPrefix, prefixLocked: true } : {}) });
  async function persistWith(record, isCurrent, ctx, prefix) {
    const safe = journal(record, ctx, prefix);
    current(isCurrent); await journalStore.write(data(safe)); current(isCurrent);
    const saved = journal(await journalStore.read(), ctx, prefix); current(isCurrent);
    if (canonical(saved) !== canonical(safe)) fail('journal-not-durable', 'Journal não confirmou persistência durável.', 'unavailable');
  }
  async function verifyWith(loaded, isCurrent, scope) {
    for (const receipt of loaded.record?.receipts ?? []) {
      if (typeof scope.port.verifyList !== 'function') fail('port-unavailable', 'Port de verificação estrita indisponível.', 'unavailable');
      current(isCurrent); const list = listReport(data(await scope.port.verifyList(receipt.domain, receipt.id)), true); current(isCurrent);
      if (list.id !== receipt.id || list.fingerprint !== receipt.fingerprint || !list.compatible || (!list.empty && loaded.record.adopted !== true)) fail('receipt-conflict');
    }
  }
  // Read-only census: sets of lists named <prefix><suffix>, grouped by prefix. Failures only hide the suggestions.
  async function discoverSets(bootstrap, isCurrent) {
    if (typeof bootstrap.port.discoverListSets !== 'function') return [];
    let found;
    current(isCurrent);
    try { found = data(await bootstrap.port.discoverListSets({ isCurrent }), 60000); } catch (error) { if (error?.code === 'stale-operation') fail('stale', 'Operação cancelada após mudança de contexto.', 'unavailable'); return []; }
    current(isCurrent);
    if (!Array.isArray(found)) return [];
    return found.filter(set => set && isValidListPrefix(set.prefix) && Array.isArray(set.lists)).map(set => {
      const lists = set.lists.filter(list => INSTALLATION_DOMAINS.includes(list?.domain) && Number.isSafeInteger(list.itemCount) && list.itemCount >= 0);
      const present = new Set(lists.map(list => list.domain)), titles = listTitlesFor(set.prefix);
      return { prefix: set.prefix, found: present.size, total: INSTALLATION_DOMAINS.length, complete: present.size === INSTALLATION_DOMAINS.length, empty: lists.filter(list => list.itemCount === 0).length, withItems: lists.filter(list => list.itemCount > 0).length, missing: INSTALLATION_DOMAINS.filter(domain => !present.has(domain)).map(domain => titles[domain]) };
    }).filter(set => set.found >= 2).sort((a, b) => a.prefix < b.prefix ? -1 : a.prefix > b.prefix ? 1 : 0);
  }
  async function inspect(options = {}) {
    lastPlan = null;
    try {
      const descriptors = Object.getOwnPropertyDescriptors(options);
      if (Reflect.ownKeys(descriptors).some(key => !['isCurrent', 'listPrefix', 'adopt'].includes(key) || !own(descriptors[key], 'value'))) fail('invalid-options');
      const isCurrent = descriptors.isCurrent?.value;
      if (isCurrent !== undefined && typeof isCurrent !== 'function') fail('invalid-current');
      const adopt = descriptors.adopt?.value;
      if (adopt !== undefined && typeof adopt !== 'boolean') fail('invalid-options');
      const { ctx, scope, bootstrap } = await resolveScope(descriptors.listPrefix?.value, isCurrent); const loaded = await loadWith(isCurrent, ctx, scope);
      const reported = reportWith(loaded, ctx, scope, adopt === true);
      // Without installation.json the site may still hold lists of earlier installations: offer them for reuse.
      const result = loaded.view.configurationExists ? reported : { ...reported, existingSets: await discoverSets(bootstrap, isCurrent) };
      if ((result.status === 'ready' || result.canResume) && (!journalStore || typeof journalStore.write !== 'function')) return { ...result, status: 'unavailable', reason: 'journal-unavailable', message: 'Journal durável indisponível; instalação e retomada não estão habilitadas.', canResume: false };
      if (result.canResume) await verifyWith(loaded, isCurrent, scope);
      current(isCurrent); if (result.status !== 'installed') lastPlan = result.plan.token;
      if (result.status === 'installed') return result; // Readers of an installed CMS need no ManageLists or write probe.
      const dependency = await prerequisites(isCurrent);
      if (!dependency.ok) return { ...result, status: 'unavailable', canResume: false, reason: 'prerequisites-unavailable', message: dependency.message ?? 'Dependências indisponíveis. Corrija os itens abaixo e verifique novamente.', checks: dependency.checks };
      return { ...result, checks: dependency.checks };
    } catch (error) { return errorResult(error); }
  }
  async function install(options = {}) {
    // Callbacks are explicit cancellation/progress hooks, never action mappings.
    let input; let isCurrent; let onProgress; let onStage; let record = null; let ctx; let scope; let writeUncertain = false;
    const stage = async value => { if (onStage) { current(isCurrent); await onStage(value); current(isCurrent); } };
    try {
      const descriptors = Object.getOwnPropertyDescriptors(options);
      if (Reflect.ownKeys(descriptors).some(key => typeof key !== 'string' || !['confirm', 'settings', 'listPrefix', 'adopt', 'plan', 'planToken', 'isCurrent', 'onProgress', 'onStage'].includes(key) || !own(descriptors[key], 'value'))) fail('invalid-options');
      isCurrent = descriptors.isCurrent?.value; onProgress = descriptors.onProgress?.value; onStage = descriptors.onStage?.value;
      if (isCurrent !== undefined && typeof isCurrent !== 'function' || onProgress !== undefined && typeof onProgress !== 'function' || onStage !== undefined && typeof onStage !== 'function') fail('invalid-callback');
      input = data(Object.fromEntries(Object.entries(descriptors).filter(([key]) => !['isCurrent', 'onProgress', 'onStage'].includes(key)).map(([key, descriptor]) => [key, descriptor.value])), 80000);
      if (input.confirm !== true) fail('confirmation-required', 'Confirme explicitamente a instalação.');
      input.settings = settings(input.settings);
      if (input.listPrefix !== undefined && !isValidListPrefix(input.listPrefix)) fail('invalid-prefix', 'Prefixo inválido: use de 2 a 20 letras ou números, começando por letra maiúscula (A-Z), sem espaços ou símbolos.');
      const started = begin(true);
      if (input.adopt !== undefined && typeof input.adopt !== 'boolean') fail('invalid-options');
      const adoptIntent = input.adopt === true;
      const requestedToken = input.planToken ?? input.plan?.token;
      if (!text(requestedToken, 50000) || requestedToken !== lastPlan || input.planToken && input.plan && input.planToken !== input.plan.token) fail('stale-plan', 'Inspecione novamente e confirme o plano atual.');
      if (STORE_LOCKS.has(journalStore)) fail('busy', 'Uma instalação já está em andamento neste processo.');
      STORE_LOCKS.add(journalStore);
      try {
        ({ ctx, scope } = await resolveScope(input.listPrefix, isCurrent, started));
        const port = scope.port;
        const portIsCurrent = isCurrent ?? (() => true);
        const load = (cur, c) => loadWith(cur, c, scope), report = (loaded, c) => reportWith(loaded, c, scope, adoptIntent), persist = (saved, cur, c) => persistWith(saved, cur, c, scope.prefix), verifyPrefix = (loaded, cur) => verifyWith(loaded, cur, scope);
        const operation = async () => {
          await stage({phase:'preflight',message:'Verificando o destino, as dependências e as permissões…'});
          let loaded = await load(isCurrent, ctx); let state = report(loaded, ctx);
          if (state.plan.token !== requestedToken) fail('stale-plan', 'O destino mudou desde a inspeção.');
          if (state.status !== 'ready' && !state.canResume) return state;
          const dependency = await prerequisites(isCurrent);
          if (!dependency.ok) return { ...state, status: 'unavailable', canResume: false, reason: 'prerequisites-unavailable', message: dependency.message ?? 'Dependências indisponíveis; nenhuma instalação foi iniciada.', checks: dependency.checks };
          // Adoption replaces any journal that merely describes these same lists; it never creates or removes a list.
          const adopting = state.mode === 'adopt';
          record = adopting ? null : loaded.record;
          if (record && canonical(record.settings) !== canonical(input.settings)) fail('settings-conflict', 'Retomada exige os mesmos ajustes iniciais.');
          if (!adopting) await verifyPrefix(loaded, isCurrent);
          if (!record) {
            record = { format: JOURNAL_FORMAT, ...ctx, listPrefix: scope.prefix, ...(adopting ? { adopted: true } : {}), settings: input.settings, receipts: adopting ? loaded.view.lists.map(list => ({ domain: list.domain, id: list.id, fingerprint: list.fingerprint })) : [], pending: null, configurationReceipt: null };
            if (adopting) await stage({ phase: 'lists', completed: 8, total: 8, message: 'Reaproveitando as oito listas existentes; nenhuma lista será criada, renomeada ou apagada…' });
            await persist(record, isCurrent, ctx);
          }
          // Every boundary rereads all eight lists, configuration and journal.
          for (let index = record.receipts.length; index < 8; index++) {
            loaded = await load(isCurrent, ctx);
            if (canonical(loaded.record) !== canonical(record) || !assessment(loaded.view, loaded.record).canResume) fail('boundary-conflict');
            await verifyPrefix(loaded, isCurrent);
            const domain = INSTALLATION_DOMAINS[index];
            await stage({phase:'lists',completed:index,total:8,message:`Criando e verificando ${scope.titles[domain]} (${index + 1} de 8). Aguarde…`});
            record.pending = { kind: 'list', domain }; await persist(record, isCurrent, ctx);
            loaded = await load(isCurrent, ctx);
            if (canonical(loaded.record) !== canonical(record) || loaded.view.configurationExists || loaded.view.lists.some((list, offset) => offset < index ? !list.exists || !list.empty || !list.compatible || list.id !== record.receipts[offset].id || list.fingerprint !== record.receipts[offset].fingerprint : list.exists)) fail('boundary-conflict');
            current(isCurrent); writeUncertain = true;
            const created = listReport(data(await port.provisionList(domain, { expectedAbsent: true, isCurrent: portIsCurrent })), true); current(isCurrent);
            if (!created.compatible || !created.empty || record.receipts.some(receipt => receipt.id === created.id)) fail('creation-unverified');
            record.receipts.push({ domain, id: created.id, fingerprint: created.fingerprint }); record.pending = null;
            await persist(record, isCurrent, ctx); writeUncertain = false;
            if (onProgress) { current(isCurrent); await onProgress({ phase: 'lists', domain, completed: index + 1, total: 8 }); current(isCurrent); }
          }
          loaded = await load(isCurrent, ctx);
          if (canonical(loaded.record) !== canonical(record) || !(adopting ? adoptionIntact(loaded, record) : assessment(loaded.view, loaded.record).canResume)) fail('boundary-conflict');
          await verifyPrefix(loaded, isCurrent);
          const configuration = { format: FORMAT, ...ctx, listPrefix: scope.prefix, lists: Object.fromEntries(record.receipts.map(receipt => [receipt.domain, { listId: receipt.id }])), initialSite: initialSite(record.settings), joomlaDiscoveryRoots: [], moduleStyles: {}, moduleStyleRevisions: {}, state: 'installed' };
          await stage({phase:'configuration',message:'Oito listas verificadas. Gravando e conferindo a configuração final…'});
          record.pending = { kind: 'configuration' }; await persist(record, isCurrent, ctx);
          loaded = await load(isCurrent, ctx);
          if (canonical(loaded.record) !== canonical(record) || loaded.view.configurationExists || loaded.view.lists.some((list, index) => !list.exists || (!adopting && !list.empty) || !list.compatible || list.id !== record.receipts[index].id || list.fingerprint !== record.receipts[index].fingerprint)) fail('boundary-conflict');
          await verifyPrefix(loaded, isCurrent);
          current(isCurrent); writeUncertain = true;
          const written = data(await port.writeConfiguration(data(configuration), { expectedAbsent: true, isCurrent: portIsCurrent, ...(adopting ? { adopt: true } : {}) })); current(isCurrent);
          keys(written, ['etag', 'configuration']);
          if (!strongETag(written.etag) || canonical(written.configuration) !== canonical(configuration)) fail('configuration-unverified');
          current(isCurrent); const verified = snapshot(await port.inspect(), ctx, scope); current(isCurrent);
          if (!verified.configurationExists || verified.configurationETag !== written.etag || canonical(verified.configuration) !== canonical(configuration) || verified.lists.some(list => !list.exists || !list.compatible || (!adopting && !list.empty) || list.issues.length || list.fingerprint !== record.receipts.find(receipt => receipt.domain === list.domain).fingerprint)) fail('configuration-unverified');
          record.configurationReceipt = written; record.pending = null; await persist(record, isCurrent, ctx); writeUncertain = false;
          lastPlan = null;
          await stage({phase:'complete',message:'Instalação concluída e verificada. Abrindo o painel…'});
          return report({ view: verified, record }, ctx);
        };
        return await (locks ? locks.withLock(operation) : operation());
      } finally { STORE_LOCKS.delete(journalStore); }
    } catch (error) {
      lastPlan = null;
      // No clearing intents, rollback or guessed adoption after any exception.
      const result = errorResult(error);
      if (record && (record.pending || writeUncertain)) Object.assign(result, { status: 'partial', receiptPending: true, reason: 'uncertain-write', settings: data(record.settings), message: `${result.message} Escrita incerta; verifique o destino antes de reiniciar.` });
      if (record && scope) {
        try {
          const saved = journal(await journalStore.read(), ctx, scope.prefix);
          if (saved) return { ...result, status: 'partial', canResume: false, receiptPending: Boolean(saved.pending), settings: data(saved.settings), reason: saved.pending ? 'uncertain-write' : result.reason };
        } catch { /* Retain the original failure; never repair an unreadable journal. */ }
      }
      return result;
    }
  }
  async function reset(options = {}) {
    lastPlan = null;
    try {
      const descriptors = Object.getOwnPropertyDescriptors(options);
      if (Reflect.ownKeys(descriptors).some(key => !['confirm', 'planToken', 'isCurrent'].includes(key) || !own(descriptors[key], 'value'))) fail('invalid-options');
      const { confirm, planToken, isCurrent } = options;
      if (confirm !== true) fail('confirmation-required', 'Confirme explicitamente o reinício da tentativa.');
      if (isCurrent !== undefined && typeof isCurrent !== 'function') fail('invalid-current');
      if (typeof journalStore?.clear !== 'function') fail('journal-unavailable');
      const started = begin();
      if (STORE_LOCKS.has(journalStore)) fail('busy');
      STORE_LOCKS.add(journalStore);
      try {
        const { ctx, scope } = await resolveScope(undefined, isCurrent, started);
        const port = scope.port;
        const load = (cur, c) => loadWith(cur, c, scope), report = (loaded, c) => reportWith(loaded, c, scope);
        const operation = async () => {
          const initial = await load(isCurrent, ctx);
          if (report(initial, ctx).plan.token !== planToken) fail('stale-plan', 'O destino mudou; verifique novamente antes de reiniciar.');
          if (!resettable(initial)) fail('reset-blocked', 'Reinício bloqueado: há configuração, conteúdo ou lista sem recibo comprovado. Nenhum dado será apagado.');
          for (const receipt of [...initial.record.receipts].reverse()) {
            const fresh = await load(isCurrent, ctx);
            if (canonical(fresh.record) !== canonical(initial.record) || !resettable(fresh)) fail('reset-conflict');
            if (!fresh.view.lists.find(list => list.domain === receipt.domain).exists) continue;
            if (typeof port.removeVerifiedEmptyList !== 'function') fail('reset-unavailable');
            current(isCurrent);
            await port.removeVerifiedEmptyList(data(receipt), { confirm: true, isCurrent: isCurrent ?? (() => true) });
            current(isCurrent);
          }
          const final = await load(isCurrent, ctx);
          if (canonical(final.record) !== canonical(initial.record) || final.view.configurationExists || final.view.lists.some(list => list.exists)) fail('reset-conflict');
          current(isCurrent); await journalStore.clear(data(initial.record)); current(isCurrent);
          if (await journalStore.read() !== null) fail('journal-not-durable');
          return { status: 'ready', reason: 'reset-complete', message: 'Tentativa reiniciada. Pacote e páginas preservados. Verifique as dependências e confirme uma nova instalação.', canResume: false };
        };
        return await (locks ? locks.withLock(operation) : operation());
      } finally { STORE_LOCKS.delete(journalStore); }
    } catch (error) { return errorResult(error); }
  }
  // Clears only this browser's journal once it is proven obsolete; never touches SharePoint.
  async function discardJournal(options = {}) {
    lastPlan = null;
    try {
      const descriptors = Object.getOwnPropertyDescriptors(options);
      if (Reflect.ownKeys(descriptors).some(key => !['confirm', 'planToken', 'isCurrent'].includes(key) || !own(descriptors[key], 'value'))) fail('invalid-options');
      const { confirm, planToken, isCurrent } = options;
      if (confirm !== true) fail('confirmation-required', 'Confirme explicitamente o descarte do registro local.');
      if (isCurrent !== undefined && typeof isCurrent !== 'function') fail('invalid-current');
      if (typeof journalStore?.clear !== 'function') fail('journal-unavailable');
      const started = begin();
      if (STORE_LOCKS.has(journalStore)) fail('busy');
      STORE_LOCKS.add(journalStore);
      try {
        const { ctx, scope } = await resolveScope(undefined, isCurrent, started);
        const operation = async () => {
          const initial = await loadWith(isCurrent, ctx, scope), state = reportWith(initial, ctx, scope);
          if (state.plan.token !== planToken) fail('stale-plan', 'O destino mudou; verifique novamente antes de descartar.');
          if (!['stale-journal', 'adoption-interrupted'].includes(state.reason) || !initial.record) fail('discard-blocked', 'O registro local não está comprovadamente obsoleto (há lista ou configuração no site). Nada foi descartado.');
          current(isCurrent); await journalStore.clear(data(initial.record)); current(isCurrent);
          if (await journalStore.read() !== null) fail('journal-not-durable', 'A limpeza do registro local não foi confirmada.', 'unavailable');
          return { status: 'ready', reason: 'journal-discarded', message: 'Registro local descartado. Nada foi alterado no SharePoint. Verifique as dependências e escolha o prefixo para instalar.', canResume: false };
        };
        return await (locks ? locks.withLock(operation) : operation());
      } finally { STORE_LOCKS.delete(journalStore); }
    } catch (error) { return errorResult(error); }
  }
  return Object.freeze({ inspect, install, reset, discardJournal });
}
