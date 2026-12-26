import { MAX_EXTENSION_ROOTS, normalizeExtensionsConfig } from './joomla-host-config.js';
import { ROOT_FIELDS, nextRootOrder, rootsInInsertionOrder } from './root-order.js';

const FORMAT = 'spjoomla-extensions-host-v1';
const FIELDS = ['joomlaDiscoveryRoots', 'moduleStyles', 'moduleStyleRevisions'];
const own = (value, key) => Object.hasOwn(value, key);
const put = (value, key, entry) => Object.defineProperty(value, key, { value: entry, enumerable: true, configurable: true, writable: true });
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
const strongETag = value => typeof value === 'string' && /^"[^"\u0000-\u001f\u007f]{1,200}"$/.test(value);
class RootsError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
const fail = (message = 'Configuração de extensões inválida.', status = 'blocked') => { throw new RootsError(message, status); };

// Data descriptors only: no getters, toJSON, sparse arrays or exotic prototypes.
// Reserved JSON keys are preserved with defineProperty, never assigned setters.
// This boundary is not a sandbox for proxies supplied by untrusted JavaScript.
function data(value) {
  const seen = new Set(); let nodes = 0; let characters = 0;
  function walk(input, depth) {
    if (++nodes > 10000 || depth > 20) fail();
    if (input === null || typeof input === 'boolean') return input;
    if (typeof input === 'string') { characters += input.length; if (characters > 262144) fail(); return input; }
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (!input || typeof input !== 'object' || seen.has(input)) fail();
    const array = Array.isArray(input); const prototype = Object.getPrototypeOf(input);
    if (array ? prototype !== Array.prototype && prototype !== null : prototype !== Object.prototype && prototype !== null) fail();
    seen.add(input);
    const descriptors = Object.getOwnPropertyDescriptors(input); const keys = Reflect.ownKeys(descriptors);
    if (keys.some(key => typeof key !== 'string') || keys.length > 10001) fail();
    const length = array ? descriptors.length.value : 0; const result = array ? [] : {};
    if (array && (length > 10000 || keys.length !== length + 1)) fail();
    for (const key of keys) {
      if (array && key === 'length') continue;
      const descriptor = descriptors[key]; characters += key.length;
      if (characters > 262144 || !descriptor.enumerable || !own(descriptor, 'value') || array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= length)) fail();
      put(result, key, walk(descriptor.value, depth + 1));
    }
    seen.delete(input); return result;
  }
  const result = walk(value, 0);
  if (new TextEncoder().encode(canonical(result)).length > 262144) fail();
  return result;
}
function object(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) fail(); return value; }
function keys(value, required, optional = []) {
  object(value);
  if (required.some(key => !own(value, key)) || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) fail();
}
function path(value) {
  if (typeof value !== 'string' || value.length > 1000 || !value.startsWith('/') || value.includes('//') || /[\\?#%:'"<>\u0000-\u0020\u007f]/.test(value) || value.split('/').some(part => part === '.' || part === '..') || value !== '/' && value.endsWith('/')) fail('Contexto de extensões inválido.');
  return value;
}
function context(port) {
  const webUrl = path(port.webUrl); const libraryPath = path(port.libraryPath);
  if (libraryPath === webUrl || webUrl !== '/' && !libraryPath.startsWith(`${webUrl}/`)) fail('Contexto de extensões inválido.');
  return { webUrl, libraryPath };
}
const subset = configuration => Object.fromEntries(FIELDS.map(key => [key, configuration[key]]));
function normalize(value, ctx, stored = false) {
  keys(value, ['joomlaDiscoveryRoots'], FIELDS.slice(1));
  if (!Array.isArray(value.joomlaDiscoveryRoots)) fail();
  for (const root of value.joomlaDiscoveryRoots) {
    keys(root, stored ? ROOT_FIELDS.slice(0, 5) : ROOT_FIELDS.slice(0, 4), stored ? ['includedSeq'] : ['discover']);
    if (typeof root.id !== 'string' || typeof root.baseUrl !== 'string' || typeof root.inventoryHash !== 'string') fail();
  }
  for (const field of FIELDS.slice(1)) if (own(value, field)) {
    for (const key of Object.keys(object(value[field]))) if (key !== key.trim()) fail('Chave de módulo não canônica.');
  }
  let normalized;
  try { normalized = normalizeExtensionsConfig(value, { webUrl: ctx.webUrl }); } catch { fail(); }
  const prefix = `${ctx.webUrl === '/' ? '' : ctx.webUrl}/SiteAssets/`;
  if (normalized.joomlaDiscoveryRoots.some(root => !root.baseUrl.startsWith(prefix) || root.baseUrl === prefix)) fail('A raiz deve estar em SiteAssets deste site.');
  if (stored && canonical(normalized) !== canonical(value)) fail('Configuração armazenada não canônica; nenhuma correção automática será feita.');
  return normalized;
}
function document(value, ctx) {
  object(value);
  if (['format', 'webUrl', 'libraryPath', ...FIELDS].some(key => !own(value, key)) || value.format !== FORMAT || value.webUrl !== ctx.webUrl || value.libraryPath !== ctx.libraryPath) fail('Configuração pertence a outro contexto ou formato.');
  normalize(subset(value), ctx, true); return value;
}
function snapshot(raw, ctx) {
  const value = data(raw); keys(value, ['configuration', 'etag']);
  if (value.configuration === null) {
    if (value.etag !== null) fail();
    return { configuration: { format: FORMAT, ...ctx, joomlaDiscoveryRoots: [], moduleStyles: {}, moduleStyleRevisions: {} }, etag: null };
  }
  if (!strongETag(value.etag)) fail('ETag forte necessário.');
  document(value.configuration, ctx); return value;
}
function options(raw, action) {
  object(raw);
  const descriptors = Object.getOwnPropertyDescriptors(raw);
  const allowed = action === 'inspect' ? ['isCurrent'] : action === 'reconcile' ? ['confirm', 'isCurrent'] : ['confirm', 'expectedETag', 'isCurrent', ...(action === 'add' ? ['input'] : action === 'remove' ? ['rootId'] : ['rootId', 'discover'])];
  if (Reflect.ownKeys(descriptors).some(key => !allowed.includes(key) || !own(descriptors[key], 'value'))) fail();
  const isCurrent = descriptors.isCurrent?.value;
  if (isCurrent !== undefined && typeof isCurrent !== 'function') fail();
  const input = data(Object.fromEntries(Object.entries(descriptors).filter(([key]) => key !== 'isCurrent').map(([key, descriptor]) => [key, descriptor.value])));
  if (action !== 'inspect' && input.confirm !== true) fail('Confirmação explícita necessária.');
  if (!['inspect', 'reconcile'].includes(action) && (!own(input, 'expectedETag') || input.expectedETag !== null && !strongETag(input.expectedETag))) fail('ETag explícito da inspeção necessário.');
  return { input, isCurrent };
}
function incoming(raw, ctx) {
  let value = data(raw);
  if (typeof value === 'string') { try { value = data(JSON.parse(value)); } catch { fail('JSON de extensões inválido.'); } }
  const config = normalize(value, ctx);
  if (config.joomlaDiscoveryRoots.length !== 1) fail('Selecione exatamente uma raiz de extensão.');
  return config;
}
function append(previous, config, sequence = nextRootOrder(previous.joomlaDiscoveryRoots)) {
  const next = data(previous); const root = config.joomlaDiscoveryRoots[0];
  const prior = next.joomlaDiscoveryRoots.find(entry => entry.id === root.id);
  const candidate = prior && prior.includedSeq === undefined ? { ...root } : { ...root, includedSeq: prior?.includedSeq ?? sequence };
  if (prior && canonical(prior) !== canonical(candidate) || next.joomlaDiscoveryRoots.some(entry => entry.id !== root.id && entry.baseUrl === root.baseUrl)) fail('Raiz imutável conflitante; use a ação de descoberta apenas para alterar a flag.');
  if (!prior) next.joomlaDiscoveryRoots.push(data(candidate));
  for (const [key, urls] of Object.entries(config.moduleStyleRevisions)) {
    const revisions = own(next.moduleStyleRevisions, key) ? next.moduleStyleRevisions[key] : {};
    for (const [url, styles] of Object.entries(urls)) {
      if (own(revisions, url) && canonical(revisions[url]) !== canonical(styles)) fail('Estilos de revisão imutável conflitantes.');
      put(revisions, url, data(styles));
    }
    put(next.moduleStyleRevisions, key, revisions);
  }
  for (const [key, styles] of Object.entries(config.moduleStyles)) put(next.moduleStyles, key, data(styles));
  return data(next);
}

function withoutRoot(configuration, rootId) {
  const root = configuration.joomlaDiscoveryRoots.find(entry => entry.id === rootId);
  if (!root) fail('Raiz aprovada não encontrada.');
  const next = data(configuration), base = root.baseUrl.replace(/\/$/, '');
  const belongs = url => url === base || url.startsWith(`${base}/`);
  next.joomlaDiscoveryRoots = next.joomlaDiscoveryRoots.filter(entry => entry.id !== rootId);
  for (const [key, styles] of Object.entries(next.moduleStyles)) {
    const kept = styles.filter(url => !belongs(url));
    if (kept.length === styles.length) continue;
    if (kept.length) put(next.moduleStyles, key, kept); else delete next.moduleStyles[key];
  }
  for (const [key, revisions] of Object.entries(next.moduleStyleRevisions)) {
    let changed = false;
    for (const [url, styles] of Object.entries(revisions)) {
      const kept = styles.filter(style => !belongs(style));
      if (belongs(url)) { delete revisions[url]; changed = true; }
      else if (kept.length !== styles.length) {
        changed = true;
        if (kept.length) put(revisions, url, kept); else delete revisions[url];
      }
    }
    if (changed && !Object.keys(revisions).length) delete next.moduleStyleRevisions[key];
  }
  return next;
}

async function clearJournal(journal, expected, isCurrent) {
  if (!journal) fail('Diário de raízes indisponível.', 'unavailable');
  if (!journal.clear) {
    // Retain semantics for the small injectable test/local journal.
    if (typeof journal.write === 'function') return journal.write(null, { isCurrent });
    fail('Limpeza confirmada do diário indisponível.', 'unavailable');
  }
  return journal.clear(data(expected), { isCurrent });
}

async function prepareActiveUsage({ activeUsage, before, after, evicted, isCurrent, current }) {
  if (!activeUsage) return { configuration: after, deferred: [] };
  if (typeof activeUsage.prepare !== 'function') fail('Porta de uso ativo indisponível.', 'unavailable');
  let plan;
  try { plan = data(await activeUsage.prepare(data({ before, after, evicted }), { isCurrent })); }
  catch (error) {
    if (error instanceof RootsError) throw error;
    const message = typeof error?.message === 'string' && /Raiz .*em uso pela extensão .*nenhuma raiz remanescente/.test(error.message);
    fail(message ? error.message : 'Não foi possível verificar o uso ativo das raízes.', message ? 'blocked' : 'unavailable');
  }
  current();
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) fail('Plano de uso ativo inválido.');
  return { configuration: data(plan.configuration ?? after), deferred: plan.deferred === undefined ? [] : data(plan.deferred) };
}

function inspection(before, journal) {
  const overCapacity = before.configuration.joomlaDiscoveryRoots.length > MAX_EXTENSION_ROOTS;
  const reconciliation = journal ? ' Há uma operação de raiz incompleta no diário; reconcile a reciclagem e a configuração antes de repetir.' : '';
  return { ...before, overCapacity, reconciliation: journal ? data(journal) : null,
    message: overCapacity ? `A lista excede o limite de ${MAX_EXTENSION_ROOTS} raízes; a inspeção permanece disponível e a inclusão de uma nova raiz reconcilia pela ordem de inclusão. Escritas comuns estão bloqueadas.${reconciliation}` : journal ? `Raízes verificadas.${reconciliation}` : 'Configuração de raízes verificada.' };
}

/** Pure post-installation engine. Host ensures CMS installation separately.
 * port: webUrl/libraryPath, read() -> {configuration:null|JSON, etag:null|strong},
 * verifyPackage(normalizedSingleRootConfig) -> exactly that verified config
 * (read-only inventory + complete XML descriptor closure; never import code),
 * write(configuration, {expectedETag:null|strong,isCurrent}) -> readback receipt.
 * Null expectedETag means exclusive creation, never overwrite. The port MUST
 * enforce ETags and invoke isCurrent immediately before transport dispatch.
 * Optional recycleRoot(root,{expectedETag,isCurrent}) recycles a package folder
 * only (never lists/libraries). activeUsage.prepare can produce a verified
 * replacement and commitRepoint acknowledges installed-record repoints. Optional
 * locks.withLock(operation) covers the whole sequence; busy protects
 * this instance only, not other instances, sessions, realms or processes.
 */
export function createExtensionRootsService({ port, locks, journal, activeUsage } = {}) {
  let busy = false;
  const usage = () => typeof activeUsage === 'function' ? activeUsage() : activeUsage;
  const ready = view => ({ status: 'ready', ...data(view), message: view.message ?? 'Configuração de raízes verificada.' });
  const readJournal = async (isCurrent) => {
    if (!journal) return null;
    try { return typeof journal.read === 'function' ? data(await journal.read({ isCurrent })) : null; }
    catch { fail('Diário de instalação ilegível; nenhuma escrita de raízes será feita.'); }
  };
  const writeJournal = async (value, isCurrent) => {
    if (!journal || typeof journal.write !== 'function') fail('Diário durável de raízes indisponível no SharePoint; a troca não será iniciada.', 'unavailable');
    await journal.write(data(value), { isCurrent });
  };
  async function run(action, raw = {}) {
    let acquired = false, uncertain = false;
    try {
      const { input, isCurrent } = options(raw, action);
      if (busy) fail('Uma operação de raízes já está em andamento.');
      if (!port || typeof port.read !== 'function' || action !== 'inspect' && typeof port.write !== 'function' || action === 'add' && typeof port.verifyPackage !== 'function' || locks && typeof locks.withLock !== 'function') fail('Port de raízes indisponível.', 'unavailable');
      const ctx = context(port);
      busy = true; acquired = true;
      const operation = async () => {
        const guard = () => { try { return (isCurrent === undefined || isCurrent() === true) && canonical(context(port)) === canonical(ctx); } catch { return false; } };
        const current = () => { if (!guard()) fail('Operação cancelada após mudança de contexto.', 'unavailable'); };
        const load = async () => { current(); const rawView = await port.read({ isCurrent: guard }); current(); return snapshot(rawView, ctx); };
        async function reconcilePending(pending, guard) {
          if (!pending) fail('Não há troca de raízes pendente no diário. A inspeção já está reconciliada.');
          if (!journal || typeof port.write !== 'function') fail('Reconciliação requer configuração e diário duráveis disponíveis.', 'unavailable');
          let currentView = await load(), pendingConfiguration = data(pending.after.configuration);
          if (pending.stage === 'deferred-admission') {
            // Configuration is already reconciled. The still unused approval is
            // reported as pending; it is retried by an ordinary add (fresh
            // ETag, verification and FIFO) and never recycled here.
            uncertain = false;
            return { status: 'reconciled', phase: 'configuration-recovered', admissionPending: true, ...data(currentView), reconciliation: data(pending),
              message: 'A configuração vencedora já foi conciliada. A aprovação pendente ainda não foi aplicada; aprove a raiz novamente para validar a nova troca FIFO.' };
          }
          if (['conflict', 'recovered'].includes(pending.stage)) {
            let conflict = pending.conflict;
            // The winner must be exactly the reviewed snapshot: ETag and content.
            if (!conflict) fail('Diario de conflito incompleto; nenhuma escrita.');
            // A winner that changed again after the conflict snapshot is only
            // re-snapshotted when it no longer lists any recycled root; this
            // keeps the next explicit click safe and never re-recycles.
            if (currentView.etag !== conflict.currentETag || canonical(currentView.configuration) !== canonical(conflict.configuration)) {
              const stillListsRecycled = currentView.configuration.joomlaDiscoveryRoots.some(root => data(pending.recycled ?? []).includes(root.id));
              if (stillListsRecycled) fail('O estado concorrente mudou; revise a leitura nova antes de aceitar a reconciliação.');
              pending = { ...pending, conflict: { currentETag: currentView.etag, beforeETag: pending.before.etag, currentRootIds: currentView.configuration.joomlaDiscoveryRoots.map(root => root.id), configuration: data(currentView.configuration) } };
              await writeJournal(pending, guard);
              conflict = pending.conflict;
            }
            const original = new Map(pending.before.configuration.joomlaDiscoveryRoots.map(root => [root.id, root]));
            const current = currentView.configuration.joomlaDiscoveryRoots;
            const recycled = data(pending.recycled ?? []);
            // Only an already-confirmed recycle is removed from the winner. Any
            // other change in the winner (new roots, flags) is preserved.
            const removable = current.filter(root => recycled.includes(root.id));
            const admitted = pendingConfiguration.joomlaDiscoveryRoots.filter(root => !original.has(root.id) && !pending.roots.some(item => item.id === root.id));
            // A consistent winner already dropped the recycled roots and may
            // carry its own new roots. It is accepted as-is: zero writes, zero
            // recycles, no overwrite; the unused approval stays pending and is
            // never falsely reported as applied.
            if (!removable.length) {
              if (pending.roots.some(item => [...Object.values(currentView.configuration.moduleStyles).flat(), ...Object.values(currentView.configuration.moduleStyleRevisions).flatMap(revisions => [...Object.keys(revisions), ...Object.values(revisions).flat()])].some(url => url === item.path || url.startsWith(`${item.path}/`)))) fail('A configuração vencedora ainda referencia uma pasta reciclada; revisão manual necessária.');
              await clearJournal(journal, pending, guard);
              uncertain = false;
              if (admitted.length) return { status: 'reconciled', phase: 'winner-preserved', admissionPending: true, ...ready(inspection(currentView, null)),
                message: 'O documento vencedor foi preservado sem escrita nem reciclagem. A aprovação pendente não foi aplicada; aprove a raiz novamente.' };
              return ready(inspection(currentView, null));
            }
            if (!removable.some(root => original.has(root.id))) fail('A raiz reciclada não pertence mais ao documento original; revise antes de reconciliar.');
            for (const root of removable) {
              const before = original.get(root.id);
              if (!before || before.baseUrl !== root.baseUrl || before.inventoryHash !== root.inventoryHash || before.baseUrl.replace(/\/$/, '') !== pending.roots.find(item => item.id === root.id)?.path) fail('O estado concorrente alterou uma raiz já reciclada; revise a pasta antes de reconciliar.');
            }
            let next = data(currentView.configuration);
            for (const root of removable) next = withoutRoot(next, root.id);
            if (pending.roots.some(item => [...Object.values(next.moduleStyles).flat(), ...Object.values(next.moduleStyleRevisions).flatMap(revisions => [...Object.keys(revisions), ...Object.values(revisions).flat()])].some(url => url === item.path || url.startsWith(`${item.path}/`)))) fail('A configuração vencedora ainda referencia uma pasta reciclada; revisão manual necessária.');
            for (const root of admitted) {
              const clash = next.joomlaDiscoveryRoots.find(kept => kept.id === root.id || kept.baseUrl === root.baseUrl);
              if (clash && (clash.id !== root.id || clash.inventoryHash !== root.inventoryHash)) fail('A aprovação pendente conflita com a configuração vencedora.');
              if (!clash) next.joomlaDiscoveryRoots.push(data(root));
            }
            // Capacity after the merge: only a root already confirmed recycled is
            // removed here. When the concurrent winner added a root, the final
            // set would exceed the limit; the still unused approval is then kept
            // as a separate admission intent instead of being falsely reported
            // as applied or silently dropping a new folder.
            if (next.joomlaDiscoveryRoots.length > MAX_EXTENSION_ROOTS && admitted.length) {
              const target = admitted.map(root => data(root));
              next.joomlaDiscoveryRoots = next.joomlaDiscoveryRoots.filter(root => !target.some(item => item.id === root.id));
            }
            if (next.joomlaDiscoveryRoots.length > MAX_EXTENSION_ROOTS) fail(`A configuração vencedora tem ${next.joomlaDiscoveryRoots.length} raízes; o limite é ${MAX_EXTENSION_ROOTS}. Nenhuma nova pasta será reciclada automaticamente: remova uma raiz explicitamente e reconcile de novo.`);
            pendingConfiguration = next;
            uncertain = true;
            pending = { ...pending, stage: 'recovered', after: { etag: null, configuration: next }, recycled, roots: data(pending.roots), conflict: { currentETag: currentView.etag, beforeETag: pending.before.etag, configuration: currentView.configuration } };
            await writeJournal(pending, guard);
            const plan = await prepareActiveUsage({ activeUsage: usage(), before: currentView.configuration, after: next, evicted: [], isCurrent: guard, current });
            pendingConfiguration = plan.configuration;
            const fresh = await load();
            if (fresh.etag !== currentView.etag || canonical(fresh.configuration) !== canonical(currentView.configuration)) fail('O vencedor mudou durante a reconciliação; nenhuma escrita.');
            pending = { ...pending, stage: 'write-dispatched', writeState: 'dispatched', configuration: pendingConfiguration };
            await writeJournal(pending, guard);
            let receipt, saved;
            try {
              receipt = snapshot(await port.write(pendingConfiguration, { expectedETag: fresh.etag, isCurrent: guard }), ctx);
              saved = await load();
              if (saved.etag !== receipt.etag || canonical(saved.configuration) !== canonical(pendingConfiguration)) fail('A configuração reconciliada não foi confirmada pela releitura.');
              pending = { ...pending, stage: 'saved', after: saved, configuration: pendingConfiguration, writeState: 'confirmed' };
            } catch (error) {
              await writeJournal({ ...pending, stage: 'write-uncertain', writeState: error?.status === 412 ? '412-dispatched' : 'uncertain' }, guard);
              throw error;
            }
            const deferred = admitted.filter(root => !next.joomlaDiscoveryRoots.some(kept => kept.id === root.id));
            if (deferred.length) {
              // Phase one ends with the winner reconciled. The still unused
              // approval stays as an explicit intent: never reported applied,
              // never recycled here; one durable journal write after the config.
              uncertain = false;
              await writeJournal({ ...pending, stage: 'deferred-admission', deferredAdmission: { roots: data(deferred), styles: data(pendingConfiguration.moduleStyles), revisions: data(pendingConfiguration.moduleStyleRevisions) } }, guard);
              uncertain = false;
              return { status: 'reconciled', phase: 'configuration-recovered', admissionPending: true, etag: saved.etag, configuration: saved.configuration, reconciliation: null,
                message: 'O documento vencedor foi conciliado sem repetir a reciclagem; a aprovação pendente ainda não foi aplicada. Execute a admissão para aplicar a troca FIFO.' };
            }
            // Mirror the ordinary path: the saved record is journaled before
            // the confirmed clear, so clear() sees exactly the stored value.
            await writeJournal(pending, guard);
            await clearJournal(journal, pending, guard);
            uncertain = false;
            return ready(inspection(await load(), null));
          }
          const sameAsBefore = canonical(currentView.configuration) === canonical(pending.before.configuration);
          const sameAsAfter = canonical(currentView.configuration) === canonical(pendingConfiguration);
          if (pending.stage !== 'saved' && !sameAsBefore && !sameAsAfter) {
            // A concurrent change may contain another user's roots. Never
            // overwrite that document or infer which write won a 412 race.
            const conflict = {
              ...pending, conflict: { currentETag: currentView.etag, beforeETag: pending.before.etag,
                currentRootIds: currentView.configuration.joomlaDiscoveryRoots.map(root => root.id), configuration: currentView.configuration }
            };
            await writeJournal({ ...pending, stage: 'conflict', conflict: conflict.conflict }, guard);
            fail('Outra alteração foi gravada na configuração. Reconciliação automática interrompida sem repetir a escrita; a inspeção mostra o estado atual para revisão.');
          }
          let saved = currentView;
          if (pending.stage !== 'saved' && !sameAsAfter) {
            const plan = await prepareActiveUsage({ activeUsage: usage(), before: pending.before.configuration, after: pendingConfiguration, evicted: pending.before.configuration.joomlaDiscoveryRoots.filter(root => pending.roots.some(item => item.id === root.id)), isCurrent: guard, current });
            pendingConfiguration = plan.configuration;
            pending = { ...pending, activeReplacements: plan.deferred, beforeETag: currentView.etag };
            if (typeof port.recycleRoot !== 'function') fail('Porta de reciclagem indisponível para a recuperação.', 'unavailable');
            for (const item of data(pending.roots)) {
              const registered = currentView.configuration.joomlaDiscoveryRoots.find(root => root.id === item.id);
              if (!registered || pending.recycled.includes(item.id)) continue;
              await port.recycleRoot(registered, { expectedETag: currentView.etag, isCurrent: guard });
              pending.recycled.push(item.id);
              await writeJournal({ ...pending, recycled: pending.recycled, stage: 'recycled' }, guard);
            }
            uncertain = true;
            pending = { ...pending, stage: 'write-dispatched', configuration: pendingConfiguration, recycled: pending.recycled, writeState: 'dispatched' };
            await writeJournal(pending, guard);
            let receipt;
            try {
              receipt = snapshot(await port.write(pendingConfiguration, { expectedETag: currentView.etag, isCurrent: guard }), ctx);
              saved = await load();
              if (saved.etag !== receipt.etag || canonical(saved.configuration) !== canonical(pendingConfiguration)) fail('A configuração reconciliada não foi confirmada pela releitura.');
            } catch (error) {
              await writeJournal({ ...pending, stage: 'write-uncertain', writeState: error?.status === 412 ? '412-dispatched' : 'uncertain' }, guard);
              throw error;
            }
            pending = { ...pending, stage: 'saved', after: saved, writeState: 'confirmed' };
            await writeJournal(pending, guard);
          }
          if (canonical(saved.configuration) !== canonical(pendingConfiguration)) fail('A configuração atual diverge do plano salvo; revise antes de confirmar a reconciliação.');
          for (const repoint of pending.activeReplacements ?? []) await usage()?.commitRepoint?.(data(repoint), { expectedETag: saved.etag, configurationETag: saved.etag, isCurrent: guard });
          await clearJournal(journal, pending, guard);
          uncertain = false;
          return ready(inspection(await load(), null));
        }
        const before = await load(), journalEntry = await readJournal(guard), pending = journalEntry?.stage === 'complete' ? null : journalEntry;
        if (action === 'inspect') return ready(inspection(before, pending));
        if (action === 'reconcile') return await reconcilePending(pending, guard);
        if (pending && pending.stage === 'deferred-admission' && action === 'add') {
          // Phase two admission of the still unused approval: an ordinary fresh
          // add, which replaces the deferred intent with its own journal record.
          await clearJournal(journal, pending, guard);
        } else if (pending) fail('Há uma troca de raiz pendente no diário. Use Reconciliar na inspeção para revalidar o estado atual; nenhuma escrita incerta será repetida.');
        if (input.expectedETag !== before.etag) fail('O destino mudou; inspecione novamente antes de confirmar.');
        const roots = before.configuration.joomlaDiscoveryRoots;
        if (roots.length > MAX_EXTENSION_ROOTS && action !== 'add') fail(`A lista excede o limite de ${MAX_EXTENSION_ROOTS} raízes. Aprove uma nova raiz para reconciliar pela ordem de inclusão; nenhuma outra escrita é aceita.`);
        let configuration, config, recycled = [], evicted = [], deferred = [], journalRecord = null;
        if (action === 'add') {
          config = incoming(input.input, ctx);
          const prior = roots.find(root => root.id === config.joomlaDiscoveryRoots[0].id);
          if (prior && roots.length > MAX_EXTENSION_ROOTS) fail('A reconciliação exige uma raiz nova; a lista acima do limite não será alterada por aprovações repetidas.');
          const sequence = nextRootOrder(roots);
          configuration = append(before.configuration, config, sequence);
          current(); const verified = data(await port.verifyPackage(data(config), { isCurrent: guard })); current();
          if (canonical(verified) !== canonical(config)) fail('A verificação do pacote divergiu da configuração aprovada.');
          const overflow = Math.max(0, configuration.joomlaDiscoveryRoots.length - MAX_EXTENSION_ROOTS);
          const ordered = rootsInInsertionOrder(configuration.joomlaDiscoveryRoots).map(item => item.root);
          // Select by recorded/legacy insertion order; package names, versions
          // and SharePoint modification dates never participate in this choice.
          evicted = ordered.slice(0, overflow);
          for (const root of evicted) configuration = withoutRoot(configuration, root.id);
        } else if (action === 'remove') {
          if (typeof input.rootId !== 'string' || !input.rootId) fail('Identificador de raiz inválido.');
          // Explicit bookkeeping removal retains its original recoverability
          // behavior. Only automatic capacity replacement recycles the folder.
          configuration = withoutRoot(before.configuration, input.rootId);
        } else {
          if (typeof input.rootId !== 'string' || typeof input.discover !== 'boolean') fail('Identificador e flag de descoberta inválidos.');
          configuration = data(before.configuration);
          const root = configuration.joomlaDiscoveryRoots.find(root => root.id === input.rootId);
          if (!root) fail('Raiz aprovada não encontrada.');
          root.discover = input.discover;
        }
        const fresh = await load();
        if (fresh.etag !== before.etag || canonical(fresh.configuration) !== canonical(before.configuration)) fail('O destino mudou durante a verificação; nenhuma escrita foi feita.');
        if (canonical(configuration) === canonical(before.configuration)) return ready(inspection(fresh, null));
        if (evicted.length) {
          if (typeof port.recycleRoot !== 'function') fail('Porta de reciclagem indisponível para a troca.', 'unavailable');
          const plan = await prepareActiveUsage({ activeUsage: usage(), before: before.configuration, after: configuration, evicted, isCurrent: guard, current });
          configuration = plan.configuration; deferred = plan.deferred;
          journalRecord = { format: 'spjoomla-root-replacement-v1', stage: 'prepared', rootIds: evicted.map(root => root.id), roots: evicted.map(root => ({ id: root.id, path: root.baseUrl.replace(/\/$/, '') })), before: { etag: before.etag, configuration: before.configuration }, after: { etag: null, configuration }, recycled, activeReplacements: deferred, writeState: 'not-dispatched' };
          await writeJournal(journalRecord, guard); current();
          // Configuration is prepared first, then folders are recycled; only
          // afterwards is the ETag-protected configuration write dispatched.
          for (const root of evicted) {
            await port.recycleRoot(data(root), { expectedETag: before.etag, isCurrent: guard });
            recycled.push(root.id);
            await writeJournal({ ...journalRecord, stage: 'recycled', recycled, writeState: 'not-dispatched' }, guard);
          }
        }
        current(); uncertain = true;
        if (evicted.length) { journalRecord = { ...journalRecord, configuration, recycled, stage: 'write-dispatched', writeState: 'dispatched' }; await writeJournal(journalRecord, guard); }
        let receipt, saved;
        try {
          receipt = snapshot(await port.write(data(configuration), { expectedETag: input.expectedETag, isCurrent: guard }), ctx); current();
          if (!strongETag(receipt.etag) || canonical(receipt.configuration) !== canonical(configuration)) fail();
          saved = await load();
          if (saved.etag !== receipt.etag || canonical(saved.configuration) !== canonical(configuration)) fail();
        } catch (error) {
          if (evicted.length) await writeJournal({ ...journalRecord, stage: 'write-uncertain', writeState: error?.status === 412 ? '412-dispatched' : 'uncertain' }, guard);
          throw error;
        }
        if (evicted.length) { journalRecord = { ...journalRecord, stage: 'saved', configuration, after: saved, writeState: 'confirmed', recycled, configWritten: true }; await writeJournal(journalRecord, guard); }
        let activeCommitIncomplete = false;
        if (deferred.length) {
          if (typeof usage()?.commitRepoint !== 'function') fail('Recibo da substituição de extensão instalada indisponível.', 'unavailable');
          for (const repoint of deferred) {
            try { await usage().commitRepoint(data(repoint), { expectedETag: saved.etag, isCurrent: guard, configuration: saved.configuration, configurationETag: saved.etag }); }
            catch { activeCommitIncomplete = true; break; }
          }
        }
        const completed = evicted.length && journal && !activeCommitIncomplete;
        const finalJournal = { ...journalRecord, rootIds: recycled, after: saved, activeReplacements: deferred, configWritten: true };
        if (evicted.length && journal) {
          if (completed) await clearJournal(journal, { ...finalJournal, stage: 'saved' }, guard);
          else await writeJournal({ ...finalJournal, stage: 'saved' }, guard);
        }
        if (activeCommitIncomplete) fail('Extensão instalada requer reconciliação de redirecionamento; nenhuma escrita será repetida.');
        uncertain = false; return ready(inspection(saved, null));
      };
      return await (locks ? locks.withLock(operation) : operation());
    } catch (error) {
      return { status: uncertain ? 'unavailable' : error instanceof RootsError ? error.status : 'unavailable', etag: null, message: uncertain ? 'Escrita incerta; não repetir automaticamente. Inspecione o destino para reconciliação.' : error instanceof RootsError ? error.message : 'Não foi possível verificar ou persistir as raízes de extensões.' };
    } finally { if (acquired) busy = false; }
  }
  return Object.freeze({ inspect: options => run('inspect', options), add: options => run('add', options), setDiscover: options => run('setDiscover', options), remove: options => run('remove', options), reconcile: options => run('reconcile', options) });
}
