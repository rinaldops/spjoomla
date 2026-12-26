/* Immediate uninstall of the SPJOOMLA core (its eight lists and installation.json).
 * No host, DOM or transport knowledge: a trusted port does the I/O. Lists are
 * identified only by the GUIDs recorded in installation.json (cross-checked with
 * the private installation journal when present) and by the title/template of the
 * prefix's declared schema. Content is NEVER deleted here: any list with items,
 * any registered extension/template or any configured extension root blocks the
 * uninstall. Everything removed goes to the SharePoint recycle bin, and a failed
 * run is safely re-runnable (absent lists are skipped, nothing outside the plan
 * is touched).
 */
import { INSTALLATION_DOMAINS } from './installation-service.js';
import { LEGACY_LIST_PREFIX, createSPJoomlaSchemas, isValidListPrefix } from '../infrastructure/spmiddle-schemas.js';

const STORE_LOCKS = new WeakSet();
const own = (value, key) => Object.hasOwn(value, key);
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
// The installer never writes site settings to the list; one row is tolerated.
const MAX_ROWS = Object.freeze({ siteConfig: 1 });
const BLOCKER_DOMAIN = Object.freeze({ extensions: 'extensions-installed', templates: 'templates-installed' });
export const CORE_UNINSTALL_PRESERVED = Object.freeze([
  'Pasta SiteAssets/spjoomla/releases e os pacotes publicados (releases/*)',
  'Pacotes de extensões (extension-packages) e demais arquivos do SiteAssets',
  'Páginas do site (.aspx) e o carregador do SPJOOMLA nelas',
  'Listas e bibliotecas de componentes e de dados de terceiros (qualquer lista que não seja uma das oito)',
  'O arquivo extensions-host.json, quando existir sem raízes nem estilos'
]);

class UninstallError extends Error {
  constructor(status, reason, message) { super(message); this.status = status; this.reason = reason; }
}
const fail = (reason, message = 'Dados de desinstalação inválidos.', status = 'blocked') => { throw new UninstallError(status, reason, message); };

export function createCoreUninstallService({ port, journalStore, locks } = {}) {
  const current = callback => { if (callback && callback() !== true) fail('stale', 'Operação cancelada após mudança de contexto.', 'unavailable'); };
  function available(writing = false) {
    if (!port || ['inspectList', 'readConfiguration', 'readExtensionRoots'].some(key => typeof port[key] !== 'function') || writing && (typeof port.recycleList !== 'function' || typeof port.recycleConfiguration !== 'function' || locks && typeof locks.withLock !== 'function')) fail('port-unavailable', 'A desinstalação está indisponível neste host. Nada foi removido.', 'unavailable');
  }
  const base = { preserved: [...CORE_UNINSTALL_PRESERVED] };

  async function readJournal(isCurrent) {
    if (journalStore == null) return null;
    if (typeof journalStore.read !== 'function') fail('journal-unavailable', 'O diário local de instalação não pode ser lido.', 'unavailable');
    current(isCurrent); const record = await journalStore.read(); current(isCurrent);
    if (record !== null && (!record || typeof record !== 'object' || Array.isArray(record))) fail('journal-conflict', 'O diário local de instalação é inválido; nada foi removido.');
    return record;
  }

  async function plan(options = {}) {
    const { isCurrent, signal } = options, portOptions = { isCurrent, signal };
    const config = await port.readConfiguration(portOptions);
    const record = await readJournal(isCurrent);
    if (!config.exists) {
      // Journal residue of a finished install whose file is already gone: only the local journal is left.
      if (record?.configurationReceipt) return await residue(record, portOptions, isCurrent);
      return { ...base, status: 'not-installed', reason: 'not-installed', blockers: [], lists: [], message: 'Não há instalação do SPJOOMLA (SiteAssets/spjoomla/installation.json ausente) neste web. Nada a desinstalar.' };
    }
    const configuration = config.configuration;
    const prefix = own(configuration, 'listPrefix') ? configuration.listPrefix : LEGACY_LIST_PREFIX;
    if (!isValidListPrefix(prefix)) fail('configuration-conflict', 'A configuração da instalação é inválida; nada foi removido.');
    const schemas = createSPJoomlaSchemas(prefix);
    const blockers = [];
    if (record) {
      const journalPrefix = own(record, 'listPrefix') ? record.listPrefix : LEGACY_LIST_PREFIX;
      const receipts = Array.isArray(record.receipts) ? record.receipts : [];
      const mismatch = journalPrefix !== prefix || receipts.some(receipt => configuration.lists[receipt?.domain]?.listId?.toLowerCase() !== String(receipt?.id).toLowerCase());
      if (mismatch) blockers.push({ reason: 'journal-conflict', message: 'O diário local de instalação não corresponde ao installation.json (prefixo ou GUIDs divergentes). Nada será removido até a divergência ser resolvida.' });
    }
    const lists = [];
    for (const domain of INSTALLATION_DOMAINS) {
      const descriptor = { domain, listId: configuration.lists[domain].listId, title: schemas[domain].displayName, template: schemas[domain].template };
      let found = null, conflict = false;
      try { found = await port.inspectList(descriptor, portOptions); }
      catch (error) { if (error?.code !== 'resource-identity-conflict') throw error; conflict = true; }
      const row = { domain, title: descriptor.title, listId: descriptor.listId, exists: Boolean(found) || conflict, itemCount: found?.itemCount ?? 0, items: found?.items ?? [], hasMore: found?.hasMore === true, fingerprint: found?.fingerprint ?? null };
      if (conflict) { row.conflict = true; blockers.push({ reason: 'list-identity-conflict', domain, title: row.title, listId: row.listId, message: `A lista ${row.title} (${row.listId}) não confere com o título/modelo esperado para o prefixo; nada será removido.` }); }
      else if (found && found.itemCount > (MAX_ROWS[domain] ?? 0)) {
        const titles = found.items.map(item => item.title).filter(Boolean);
        blockers.push({ reason: BLOCKER_DOMAIN[domain] ?? 'list-not-empty', domain, title: row.title, count: found.itemCount, items: titles,
          message: domain === 'extensions' ? `Há ${found.itemCount} extensão(ões) registrada(s) em ${row.title}: desinstale-as em Gerenciar extensões.`
            : domain === 'templates' ? `Há ${found.itemCount} template(s) registrado(s) em ${row.title}: desinstale-os em Gerenciar extensões.`
            : `A lista ${row.title} contém ${found.hasMore ? 'mais de ' : ''}${found.itemCount} item(ns): esvazie-a antes de desinstalar.` });
      }
      lists.push(row);
    }
    const roots = await port.readExtensionRoots(portOptions);
    const configured = { roots: [...(configuration.joomlaDiscoveryRoots ?? []), ...(roots.roots ?? [])], moduleStyleCount: Object.keys(configuration.moduleStyles ?? {}).length + (roots.moduleStyleCount ?? 0), unreadable: roots.valid === false };
    if (configured.unreadable) blockers.push({ reason: 'extension-roots-unreadable', message: 'O arquivo extensions-host.json não pôde ser interpretado; verifique-o antes de desinstalar.' });
    else if (configured.roots.length || configured.moduleStyleCount) blockers.push({ reason: 'extension-roots-installed', message: 'Há raízes de extensões ou estilos de módulo configurados: remova-os em Gerenciar extensões antes de desinstalar.' });
    const remaining = lists.filter(list => list.exists).length;
    const mode = remaining === lists.length ? 'immediate' : 'resume';
    const token = canonical({ prefix, etag: config.etag, lists: lists.map(list => [list.domain, list.listId, list.exists, list.fingerprint, list.conflict === true]), roots: configured, journal: Boolean(record) });
    return { ...base, status: blockers.length ? 'blocked' : 'ready', reason: blockers.length ? 'blocked' : mode, mode, listPrefix: prefix, configuration: { path: port.configurationPath, etag: config.etag }, lists, extensionRoots: configured, journalPresent: Boolean(record), blockers,
      message: blockers.length ? 'Desinstalação bloqueada: resolva os itens listados. Nenhuma lista será removida enquanto houver conteúdo, extensões ou templates.'
        : mode === 'resume' ? 'Uma desinstalação anterior foi interrompida: somente o que falta será removido.'
        : 'Instalação sem conteúdo: as oito listas vazias e o installation.json podem ser removidos (lixeira do SharePoint).', token };
  }

  // Only the local journal of an already removed installation remains: verify the lists are gone first.
  async function residue(record, portOptions, isCurrent) {
    const prefix = own(record, 'listPrefix') ? record.listPrefix : LEGACY_LIST_PREFIX;
    if (!isValidListPrefix(prefix) || !Array.isArray(record.receipts)) fail('journal-conflict', 'O diário local de instalação é inválido; nada foi removido.');
    const schemas = createSPJoomlaSchemas(prefix), blockers = [], lists = [];
    for (const receipt of record.receipts) {
      if (!INSTALLATION_DOMAINS.includes(receipt?.domain)) fail('journal-conflict', 'O diário local de instalação é inválido; nada foi removido.');
      const descriptor = { domain: receipt.domain, listId: receipt.id, title: schemas[receipt.domain].displayName, template: schemas[receipt.domain].template };
      let found = null;
      try { found = await port.inspectList(descriptor, portOptions); } catch (error) { if (error?.code !== 'resource-identity-conflict') throw error; found = { conflict: true }; }
      lists.push({ domain: descriptor.domain, title: descriptor.title, listId: descriptor.listId, exists: Boolean(found), itemCount: found?.itemCount ?? 0, items: [], fingerprint: found?.fingerprint ?? null });
      if (found) blockers.push({ reason: 'journal-lists-present', domain: descriptor.domain, title: descriptor.title, message: `A lista ${descriptor.title} ainda existe, embora o installation.json tenha sido removido; resolva antes de limpar o diário.` });
    }
    return { ...base, status: blockers.length ? 'blocked' : 'ready', reason: blockers.length ? 'blocked' : 'cleanup', mode: 'cleanup', listPrefix: prefix, configuration: { path: port.configurationPath, etag: null }, lists, extensionRoots: { roots: [], moduleStyleCount: 0 }, journalPresent: true, blockers,
      message: blockers.length ? 'Desinstalação bloqueada.' : 'As listas e o installation.json já foram removidos; resta limpar o diário local desta instalação.', token: canonical({ residue: true, prefix, lists: lists.map(list => [list.domain, list.listId, list.exists]) }) };
  }

  const errorResult = error => ({ ...base, status: error instanceof UninstallError ? error.status : 'unavailable', reason: error instanceof UninstallError ? error.reason : (error?.code ?? 'port-failure'), blockers: [], lists: [],
    message: error instanceof UninstallError ? error.message : Number.isInteger(error?.status) ? `O SharePoint recusou a operação (HTTP ${error.status}). Verifique permissões e conexão; nada será repetido automaticamente.` : ['stale-operation', 'operation-aborted'].includes(error?.code) ? 'Operação cancelada. Verifique o estado antes de tentar novamente.' : 'Não foi possível verificar a instalação. Nada foi removido.' });

  async function inspect(options = {}) {
    try {
      const descriptors = Object.getOwnPropertyDescriptors(options);
      if (Reflect.ownKeys(descriptors).some(key => !['isCurrent', 'signal'].includes(key) || !own(descriptors[key], 'value'))) fail('invalid-options');
      const { isCurrent, signal } = options;
      if (isCurrent !== undefined && typeof isCurrent !== 'function') fail('invalid-current');
      available();
      return await plan({ isCurrent, signal });
    } catch (error) { return errorResult(error); }
  }

  async function uninstall(options = {}) {
    const removed = { lists: 0, configuration: false, journal: false };
    let started = false;
    try {
      const descriptors = Object.getOwnPropertyDescriptors(options);
      if (Reflect.ownKeys(descriptors).some(key => !['confirm', 'plan', 'isCurrent', 'signal', 'onProgress'].includes(key) || !own(descriptors[key], 'value'))) fail('invalid-options');
      const { confirm, plan: confirmed, isCurrent, signal, onProgress } = options;
      if (confirm !== true) fail('confirmation-required', 'Confirme explicitamente a desinstalação.');
      if (isCurrent !== undefined && typeof isCurrent !== 'function' || onProgress !== undefined && typeof onProgress !== 'function' || signal !== undefined && !(signal instanceof AbortSignal)) fail('invalid-options');
      available(true);
      if (!confirmed || typeof confirmed.token !== 'string') fail('stale-plan', 'Verifique novamente e confirme o plano atual.');
      if (STORE_LOCKS.has(port)) fail('busy', 'Uma desinstalação já está em andamento neste processo.');
      STORE_LOCKS.add(port);
      try {
        const operation = async () => {
          const portOptions = { isCurrent, signal };
          const emit = async event => { current(isCurrent); if (onProgress) await onProgress({ ...event }); current(isCurrent); };
          const fresh = await plan(portOptions);
          if (fresh.token !== confirmed.token) fail('stale-plan', 'O destino mudou desde a verificação; verifique novamente.');
          if (fresh.status !== 'ready') return fresh;
          const total = fresh.lists.filter(list => list.exists).length;
          let completed = 0;
          for (const list of [...fresh.lists].reverse()) {
            if (!list.exists) continue;
            await emit({ phase: 'lists', domain: list.domain, title: list.title, completed, total, message: `Movendo ${list.title} para a lixeira (${completed + 1} de ${total})…` });
            started = true;
            const result = await port.recycleList({ domain: list.domain, listId: list.listId, title: list.title, template: createSPJoomlaSchemas(fresh.listPrefix)[list.domain].template }, { expectedFingerprint: list.fingerprint, maxItems: MAX_ROWS[list.domain] ?? 0, isCurrent, signal });
            if (result?.verifiedAbsent !== true) fail('absence-unverified', 'A remoção da lista não foi confirmada.', 'partial');
            removed.lists++; completed++;
          }
          if (fresh.mode !== 'cleanup') {
            await emit({ phase: 'configuration', completed, total, message: 'Movendo o installation.json para a lixeira…' });
            // The file goes only after every list is verified absent.
            for (const list of fresh.lists) if (await port.inspectList({ domain: list.domain, listId: list.listId, title: list.title, template: createSPJoomlaSchemas(fresh.listPrefix)[list.domain].template }, portOptions)) fail('list-still-present', `A lista ${list.title} ainda existe; o installation.json foi preservado.`, 'partial');
            started = true;
            const file = await port.recycleConfiguration({ etag: fresh.configuration.etag, isCurrent, signal });
            if (file?.verifiedAbsent !== true) fail('absence-unverified', 'A remoção do installation.json não foi confirmada.', 'partial');
            removed.configuration = true;
          }
          if (journalStore != null) {
            await emit({ phase: 'journal', completed, total, message: 'Limpando o diário local desta instalação…' });
            const record = await readJournal(isCurrent);
            if (record !== null) {
              if (typeof journalStore.clear !== 'function') fail('journal-unavailable', 'O diário local não pode ser limpo.', 'partial');
              await journalStore.clear(record);
              if (await journalStore.read() !== null) fail('journal-not-cleared', 'A limpeza do diário local não foi confirmada.', 'partial');
              removed.journal = true;
            }
          }
          await emit({ phase: 'complete', completed, total, message: 'Desinstalação concluída.' });
          return { ...base, status: 'complete', reason: 'complete', blockers: [], lists: fresh.lists, removed: { ...removed }, message: 'Desinstalação concluída e verificada. As listas e o installation.json estão na lixeira do SharePoint; o pacote e as páginas foram preservados.' };
        };
        return await (locks ? locks.withLock(operation) : operation());
      } finally { STORE_LOCKS.delete(port); }
    } catch (error) {
      const result = errorResult(error);
      if (started) return { ...result, status: 'partial', removed: { ...removed }, message: `${result.message} A desinstalação ficou parcial e consistente: execute-a novamente para concluir; nada fora do plano foi tocado.` };
      return { ...result, removed: { ...removed } };
    }
  }

  return Object.freeze({ inspect, uninstall });
}
