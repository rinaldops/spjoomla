/*
 * Serviço de preparação de armazenamento de componentes externos (Ordem A fase 2).
 * Engine PURA: recebe port confiável (infrastructure/sharepoint-component-storage.js),
 * `extensions` repository (linha da extensão com ETag), journalStore durável e
 * preflight { ensureManageLists }. Nada aqui decide transporte; nenhuma
 * gravação acontece nas listas de domínio do componente.
 *
 * Fases (decisão do usuário 16/12/2026):
 *   Aguardando configuração → (assistente) → Configurando (journal) → Pronto
 *   - Criar: prefixo ^[A-Z][A-Za-z0-9]{1,19}$, nomes finais = prefixo+suffix
 *     (título E URL), expectedAbsent duplo + readback estrito, sem adoção.
 *   - Vincular: admin escolhe a lista/biblioteca do kind certo; verificação de
 *     schema (campos exigidos presentes/compatíveis, choices declaradas
 *     contidas nas existentes — comparação exata; User/Lookup/Taxonomy como
 *     extras informativos), mostra divergências, NÃO grava dados.
 *   - Vínculo persistido pelo NÚCLEO na linha da extensão (StorageJson):
 *     { version, prefix, mode, resources: { key: { listId, kind, serverRelativeUrl, title, fingerprint } } }
 *   - Falha: journal preserva recibos; retomada sem regravação do já criado.
 */
import { ValidationError } from '../core/contracts.js';

const PREFIX_PATTERN = /^[A-Z][A-Za-z0-9]{1,19}$/;

function conflict(message) { return Object.assign(new Error(message), { code: 'concurrency-conflict' }); }

function requireEtag(etag, label = 'etag') {
  if (typeof etag !== 'string' || !etag.trim() || etag.trim() === '*') throw new ValidationError(`${label} específico é obrigatório para alterar um registro existente.`);
}

function currentWriteGuard(isCurrent) {
  return () => { if (typeof isCurrent === 'function' && !isCurrent()) throw new ValidationError('A tela não está mais ativa; nenhum vínculo foi gravado.'); };
}

/** Fingerprint determinístico da DECLARAÇÃO de storage (sem crypto — forma canônica isola a intenção). */
async function canonicalDeclarationFingerprint(resources) {
  const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
  const source = resources.map(({ key, kind, suffix, title, folder, fields, indexes }) => ({ key, kind, suffix, title, ...(folder !== undefined ? { folder } : {}), fields, indexes }));
  const encoded = new TextEncoder().encode(canonical(source));
  if (!globalThis.crypto?.subtle?.digest) return canonical(source);
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Valida a FORMA canônica dos vínculos antes de gravar/ler. */
function normalizeBindings(value) {
  if (value === undefined || value === null || value === '') return null;
  let data;
  try { data = typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.version !== 1) return null;
  const prefix = typeof data.prefix === 'string' ? data.prefix : '';
  if (prefix && !PREFIX_PATTERN.test(prefix)) return null;
  const mode = data.mode === 'create' || data.mode === 'link' ? data.mode : '';
  const resources = data.resources;
  if (!resources || typeof resources !== 'object' || Array.isArray(resources)) return null;
  const normalized = {};
  for (const [key, binding] of Object.entries(resources)) {
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(key)) return null;
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return null;
    if (typeof binding.listId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(binding.listId)) return null;
    if (binding.kind !== 'list' && binding.kind !== 'library') return null;
    if (typeof binding.serverRelativeUrl !== 'string' || !binding.serverRelativeUrl.startsWith('/') || binding.serverRelativeUrl.includes('..')) return null;
    if (typeof binding.title !== 'string' || !binding.title) return null;
    if (typeof binding.fingerprint !== 'string' || !binding.fingerprint) return null;
    normalized[key] = { listId: binding.listId.toLowerCase(), kind: binding.kind, serverRelativeUrl: binding.serverRelativeUrl, title: binding.title, fingerprint: binding.fingerprint };
  }
  return { version: 1, prefix, mode, resources: normalized };
}

export function storageBindingsJson(bindings) {
  const normalized = normalizeBindings(bindings);
  if (!normalized) throw new ValidationError('Vínculos de armazenamento inválidos. Nenhum dado foi alterado.');
  return JSON.stringify({ version: 1, prefix: normalized.prefix, mode: normalized.mode, resources: normalized.resources });
}

/**
 * `storagePort` — port de infraestrutura (createSharePointComponentStoragePort).
 * `extensions` — repository com findById/update({ etag })/create.
 * `journalStoreFor` — fatory `(extensionKey) => journal` durável por componente
 *                    ({ read({isCurrent}), write(value,{isCurrent}), setCurrent });
 *                    a chave é sanitizada pela própria fatory (mesma forma do
 *                    journal de migração de extensões, arquivos por chave).
 * `getComponentRow(key)` — deve devolver a linha atual da extensão (com etag).
 * `ensureManageLists` — preflight opcional; quando omisso, o port de
 *                       infraestrutura.setState responde pela checagem.
 * `storageWritable` — prova da coluna StorageJson (probeExtensionStorageColumn);
 *                     `true` é o default para consumidores de teste; `false`
 *                     recusa create/bind/unbind ANTES de qualquer provisionamento
 *                     ou gravação (inspeções de leitura seguem disponíveis).
 */
export function createComponentStorageService({ storagePort, extensions, journalStoreFor, ownershipStore, getComponentRow, ensureManageLists, storageWritable = true } = {}) {
  if (ownershipStore && (typeof ownershipStore.read !== 'function' || typeof ownershipStore.record !== 'function')) throw new TypeError('ownershipStore deve fornecer read/record.');
  if (storageWritable !== undefined && typeof storageWritable !== 'boolean') throw new TypeError('storageWritable deve ser um boolean (prova probeExtensionStorageColumn da coluna StorageJson).');
  const writable = storageWritable === true;
  const requireWritable = () => {
    if (!writable) throw new ValidationError('A coluna StorageJson não foi provisionada nesta instalação (schemaVersion 4). Execute o provisionamento; nenhum dado foi alterado.');
  };
  if (!storagePort || typeof storagePort.inspectResource !== 'function' || typeof storagePort.provisionResource !== 'function') {
    throw new TypeError('storagePort deve ser o resultado de createSharePointComponentStoragePort.');
  }
  if (!extensions || typeof extensions.findById !== 'function' || typeof extensions.update !== 'function') {
    throw new TypeError('extensions repository é obrigatório (findById/update com ETag).');
  }
  if (typeof getComponentRow !== 'function') throw new TypeError('getComponentRow(key) é obrigatório.');
  // A MESMA instância do journal precisa durar a sessão do serviço: o protocolo
  // ETag/write compara o ETag conhecido por instância (journal por arquivo, mesma
  // forma do journal de migracoes — que tambem é reusado via Map pelo controller).
  // Recriar a instância a cada leitura/escrita descartaria o ETag conhecido e
  // recusaria a segunda escrita com falso conflito.
  const journalInstances = new Map();
  const journalFor = (extensionKey) => {
    if (typeof journalStoreFor !== 'function') return null;
    if (!journalInstances.has(extensionKey)) {
      const journal = journalStoreFor(extensionKey);
      journalInstances.set(extensionKey, journal ?? null);
    }
    return journalInstances.get(extensionKey);
  };
  const readJournal = async (extensionKey, isCurrent) => {
    const journal = journalFor(extensionKey);
    if (!journal) return null;
    const value = await journal.read({ isCurrent });
    if (value !== null && value !== undefined && (typeof value !== 'object' || Array.isArray(value) || typeof value.prefix !== 'string' || typeof value.declarationFingerprint !== 'string' || !Array.isArray(value.receipts))) {
      throw new ValidationError('Journal de armazenamento inválido; recarregue e repare a preparação antes de continuar.');
    }
    return value ?? null;
  };
  const writeJournal = async (extensionKey, value, isCurrent) => {
    const journal = journalFor(extensionKey);
    if (!journal || typeof journal.write !== 'function') throw new ValidationError('Journal durável indisponível; nenhuma estrutura foi criada.');
    await journal.write(value, { isCurrent });
  };

  const declarationFor = (resource, prefix) => ({ key: resource.key, kind: resource.kind, suffix: resource.suffix, prefix, title: resource.title, ...(resource.folder !== undefined ? { folder: resource.folder } : {}), fields: resource.fields, indexes: resource.indexes });
  const samePlan = (journal, prefix, fingerprint) => journal?.prefix === prefix && journal.declarationFingerprint === fingerprint;
  const validateReceipts = (receipts, resources) => {
    const keys = new Set(resources.map(resource => resource.key));
    if (receipts.some(receipt => !receipt || !keys.has(receipt.key)) || new Set(receipts.map(receipt => receipt.key)).size !== receipts.length) throw new ValidationError('Recibos do journal inválidos; preparação bloqueada.');
  };
  async function verifyReceipt(receipt, resource, prefix, isCurrent, signal) {
    if (receipt.state === 'reserved') {
      // Reservation is an original durable POST receipt, not a completed binding.
      // No fingerprint or compatible schema is required until configuration ends.
      await storagePort.verifyReservedResource(declarationFor(resource, prefix), receipt, { isCurrent, signal });
      return receipt;
    }
    const binding = normalizeBindings({ version: 1, prefix, mode: 'create', resources: { [resource.key]: receipt } })?.resources[resource.key];
    if (!binding || binding.kind !== resource.kind || binding.title !== `${prefix}${resource.suffix}`) throw new ValidationError('Recibo de criação inválido; nenhuma estrutura foi criada.');
    const declaration = declarationFor(resource, prefix);
    const expectedUrl = typeof storagePort.resourceRootUrl === 'function' ? storagePort.resourceRootUrl(declaration) : binding.serverRelativeUrl;
    const report = await storagePort.inspectResource(binding.listId, declaration, { isCurrent, signal });
    if (!report.compatible || report.info?.id !== binding.listId || report.info.itemCount !== 0 || report.info.title !== binding.title || report.info.serverRelativeUrl !== expectedUrl || binding.serverRelativeUrl !== expectedUrl || report.fingerprint !== binding.fingerprint) {
      throw new ValidationError('A estrutura do recibo mudou ou não está vazia; a retomada foi bloqueada. Nenhum vínculo foi gravado.');
    }
    return binding;
  }

  /** Estado declarado × vinculado da linha (dados puros). */
  async function inspect({ extensionKey, isCurrent } = {}) {
    const row = await getComponentRow(extensionKey);
    if (!row) throw new ValidationError('Componente não encontrado.');
    let manifest;
    try { manifest = JSON.parse(row.manifestJson || '{}'); } catch { throw new ValidationError('Envelope do componente inválido; repare o registro antes de continuar.'); }
    const declared = Array.isArray(manifest.storage) ? manifest.storage : [];
    const bindings = normalizeBindings(row.storageJson);
    const resources = declared.map((resource) => ({
      key: resource.key, kind: resource.kind, suffix: resource.suffix,
      title: resource.title ?? resource.suffix, ...(resource.folder !== undefined ? { folder: resource.folder } : {}), fields: resource.fields ?? [], indexes: resource.indexes ?? [],
      binding: bindings?.resources[resource.key] ?? null
    }));
    const missing = resources.filter(resource => !resource.binding).map(resource => resource.key);
    const journal = await readJournal(extensionKey, isCurrent);
    return {
      extensionKey: row.key,
      status: !declared.length ? 'ready' : missing.length ? 'waiting' : 'ready',
      missing,
      resources,
      prefix: bindings?.prefix ?? '',
      mode: bindings?.mode ?? '',
      journal
    };
  }

  /** Prévia de criação: nomes finais + conflito de título/URL por recurso. Somente leitura. */
  async function previewCreate({ extensionKey, prefix, isCurrent } = {}) {
    if (!PREFIX_PATTERN.test(prefix ?? '')) throw new ValidationError('Prefixo deve ser PascalCase ASCII de 2 a 20 caracteres (^[A-Z][A-Za-z0-9]{1,19}$), sem acentos, cedilha ou espaços.');
    const state = await inspect({ extensionKey, isCurrent });
    const fingerprint = await canonicalDeclarationFingerprint(state.resources);
    const receipts = samePlan(state.journal, prefix, fingerprint) ? state.journal.receipts : [];
    validateReceipts(receipts, state.resources);
    const preview = [];
    for (const resource of state.resources) {
      const finalName = `${prefix}${resource.suffix}`;
      const declaration = declarationFor(resource, prefix);
      const known = receipts.find(receipt => receipt.key === resource.key);
      if (known) await verifyReceipt(known, resource, prefix, isCurrent);
      const titleMatch = await storagePort.listByTitle(finalName, { isCurrent });
      const titleConflict = Boolean(titleMatch && (!known || titleMatch.id !== known.listId));
      const urlConflict = typeof storagePort.resourceUrlConflict === 'function' ? await storagePort.resourceUrlConflict(declaration, { isCurrent }) : false;
      preview.push({ key: resource.key, kind: resource.kind, suffix: resource.suffix, title: resource.title, finalName, titleConflict, urlConflict, resumed: Boolean(known), reserved: known?.state === 'reserved', blocked: titleConflict || (urlConflict && !known) });
    }
    return { prefix, resources: preview, canCreate: preview.every(entry => !entry.blocked) };
  }

  /** Cria estruturas novas com journal durável e grava os vínculos no fim (ETag da linha). */
  async function create({ extensionKey, prefix, confirm, etag, isCurrent, signal } = {}) {
    if (confirm !== true) throw new ValidationError('Confirmação explícita é obrigatória.');
    requireEtag(etag, 'etag do componente');
    requireWritable();
    if (!PREFIX_PATTERN.test(prefix ?? '')) throw new ValidationError('Prefixo deve ser PascalCase ASCII de 2 a 20 caracteres, sem acentos, cedilha ou espaços.');
    const state = await inspect({ extensionKey, isCurrent });
    if (!state.resources.length) throw new ValidationError('Componente não declara armazenamento.');
    const checkRow = async () => {
      currentWriteGuard(isCurrent)();
      if (signal?.aborted) throw new ValidationError('Operação cancelada.');
      const row = await getComponentRow(extensionKey);
      if (!row || row.etag !== etag) throw conflict('O registro do componente mudou; recarregue antes de confirmar.');
      currentWriteGuard(isCurrent)();
      return row;
    };
    await checkRow();
    if (ensureManageLists) {
      try { await ensureManageLists({ isCurrent, signal }); }
      catch (error) { throw new ValidationError(error?.code === 'manage-lists-required' ? 'Permissão ManageLists não foi comprovada no web atual. Solicite permissão para gerenciar listas.' : 'Falha ao verificar permissões; nenhuma estrutura foi criada.'); }
    }
    // O journal se liga à INTENÇÃO corrente: prefixo + declaração de storage do
    // manifesto vigente (fingerprint canônico). Recibos de OUTRO plano (prefixo
    // divergente ou schema redeclarado pelo pacote) NÃO são reutilizados: a
    // tentativa antiga não representa esta intenção e regravá-la vincularia
    // GUIDs de estruturas criadas para outra declaração.
    const declarationFingerprint = await canonicalDeclarationFingerprint(state.resources);
    let journal = state.journal;
    if (!samePlan(journal, prefix, declarationFingerprint)) journal = null;
    const receipts = journal ? [...journal.receipts] : [];
    const operationId = journal?.operationId ?? globalThis.crypto?.randomUUID?.() ?? `creation-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const ownership = ownershipStore ? await ownershipStore.read(extensionKey, { isCurrent }) : { receipts: [] };
    if (!Array.isArray(ownership?.receipts)) throw new ValidationError('Recibos de ownership inválidos.');
    validateReceipts(receipts, state.resources);
    // Verifica TODOS os recibos antes de criar qualquer recurso restante.
    for (const resource of state.resources) {
      const known = receipts.find(receipt => receipt.key === resource.key);
      if (known) {
        if (ownershipStore && !ownership.receipts.some(proof => proof.origin === 'created' && proof.operationId === operationId && proof.componentKey === extensionKey && proof.resourceKey === resource.key && ['listId', 'kind', 'title', 'serverRelativeUrl'].every(key => proof[key] === known[key]))) throw new ValidationError('Retomada sem recibo durável de criação; ownership desconhecido.');
        await verifyReceipt(known, resource, prefix, isCurrent, signal);
      }
    }
    await checkRow();
    await writeJournal(extensionKey, { prefix, declarationFingerprint, operationId, receipts }, isCurrent);
    const results = [];
    for (const resource of state.resources) {
      const known = receipts.find(receipt => receipt.key === resource.key);
      if (known && known.state !== 'reserved') { results.push({ ...resource, binding: await verifyReceipt(known, resource, prefix, isCurrent, signal) }); continue; }
      await checkRow();
      const saveReceipt = async receipt => {
        const index = receipts.findIndex(entry => entry.key === resource.key);
        if (index < 0) receipts.push(receipt); else receipts[index] = receipt;
        await writeJournal(extensionKey, { prefix, declarationFingerprint, operationId, receipts }, isCurrent);
      };
      const created = known
        ? await storagePort.resumeReservedResource(declarationFor(resource, prefix), known, { isCurrent, signal })
        : await storagePort.provisionResource(declarationFor(resource, prefix), { expectedAbsent: true, isCurrent, signal, onReserved: async reservation => {
          // Only this original POST acknowledgement establishes ownership, before fields.
          if (ownershipStore) await ownershipStore.record({ componentKey: extensionKey, resourceKey: resource.key, listId: reservation.listId, kind: reservation.kind, title: reservation.title, serverRelativeUrl: reservation.serverRelativeUrl, origin: 'created', operationId }, { isCurrent });
          await saveReceipt({ key: resource.key, state: 'reserved', listId: reservation.listId, kind: reservation.kind, title: reservation.title, serverRelativeUrl: reservation.serverRelativeUrl });
        } });
      const receipt = { key: resource.key, ...created };
      await saveReceipt(receipt);
      results.push({ ...resource, binding: receipt });
    }
    // Grava os vínculos na linha da extensão (ETag exato; write-guard da coluna).
    const row = await getComponentRow(extensionKey);
    if (!row) throw conflict('O registro do componente não está mais disponível; recarregue antes de confirmar.');
    if (row.etag !== etag) throw conflict('O registro do componente mudou; recarregue antes de confirmar.');
    const bindings = normalizeBindings(row.storageJson);
    const resources = { ...(bindings?.resources ?? {}) };
    for (const result of results) resources[result.key] = result.binding;
    const updated = await extensions.update(row.id, {
      storageJson: storageBindingsJson({ version: 1, prefix, mode: 'create', resources })
    }, { etag, writeGuard: currentWriteGuard(isCurrent) });
    await writeJournal(extensionKey, null, isCurrent);
    return { row: updated, resources };
  }

  /** Candidatos de vínculo do kind certo, excluindo listas internas e já vinculadas. */
  async function listCandidates({ extensionKey, resourceKey, isCurrent } = {}) {
    const state = await inspect({ extensionKey, isCurrent });
    const resource = state.resources.find(entry => entry.key === resourceKey);
    if (!resource) throw new ValidationError(`Recurso ${String(resourceKey)} não é declarado por este componente.`);
    const boundTitles = state.resources.filter(entry => entry.binding).map(entry => entry.binding.title);
    const wantedTemplate = resource.kind === 'library' ? 101 : 100;
    const registry = await storagePort.listRegistry({ excludeTitles: boundTitles, isCurrent });
    return registry.filter(list => list.template === wantedTemplate);
  }

  /** Verificação de compatibilidade SOMENTE LEITURA (não grava nada na lista alvo). */
  async function checkLink({ extensionKey, resourceKey, listId, isCurrent } = {}) {
    const state = await inspect({ extensionKey, isCurrent });
    const resource = state.resources.find(entry => entry.key === resourceKey);
    if (!resource) throw new ValidationError(`Recurso ${String(resourceKey)} não é declarado por este componente.`);
    const report = await storagePort.inspectResource(listId, { kind: resource.kind, fields: resource.fields }, { isCurrent });
    return {
      key: resource.key, listId: String(listId).toLowerCase(),
      compatible: report.compatible && Number.isInteger(Number(report.info.itemCount)) ? report.compatible : false,
      blocking: report.blocking, informational: report.informational,
      fingerprint: report.fingerprint, info: report.info
    };
  }

  /** Vincula estrutura existente: verifica, grava vínculo na LINHA (ETag), sem dados na lista. */
  async function bind({ extensionKey, resourceKey, listId, confirm, etag, isCurrent } = {}) {
    if (confirm !== true) throw new ValidationError('Confirmação explícita é obrigatória.');
    requireEtag(etag, 'etag do componente');
    requireWritable();
    const check = await checkLink({ extensionKey, resourceKey, listId, isCurrent });
    if (!check.compatible) {
      throw new ValidationError(`A estrutura selecionada diverge do schema declarado (${check.blocking.slice(0, 5).join(', ')}). Nenhum dado foi alterado.`);
    }
    const state = await inspect({ extensionKey, isCurrent });
    const resource = state.resources.find(entry => entry.key === resourceKey);
    if (!resource) throw new ValidationError(`Recurso ${String(resourceKey)} não é declarado por este componente.`);
    const row = await getComponentRow(extensionKey);
    if (!row) throw conflict('O registro do componente não está mais disponível; recarregue antes de vincular.');
    if (row.etag !== etag) throw conflict('O registro do componente mudou; recarregue antes de vincular.');
    const bindings = normalizeBindings(row.storageJson);
    const resources = { ...(bindings?.resources ?? {}) };
    resources[resourceKey] = { listId: check.listId, kind: resource.kind, serverRelativeUrl: check.info.serverRelativeUrl ?? '', title: check.info.title, fingerprint: check.fingerprint };
    const updated = await extensions.update(row.id, {
      storageJson: storageBindingsJson({ version: 1, prefix: bindings?.prefix ?? '', mode: bindings?.mode === 'create' ? 'create' : 'link', resources })
    }, { etag, writeGuard: currentWriteGuard(isCurrent) });
    return { row: updated, resource: resourceKey };
  }

  /** Remove um vínculo (volta para Aguardando configuração; nada é apagado). */
  async function unbind({ extensionKey, resourceKey, confirm, etag, isCurrent } = {}) {
    if (confirm !== true) throw new ValidationError('Confirmação explícita é obrigatória.');
    requireEtag(etag, 'etag do componente');
    requireWritable();
    const row = await getComponentRow(extensionKey);
    if (!row) throw conflict('O registro do componente não está mais disponível; recarregue antes de desvincular.');
    if (row.etag !== etag) throw conflict('O registro do componente mudou; recarregue antes de desvincular.');
    const bindings = normalizeBindings(row.storageJson);
    if (!bindings?.resources[resourceKey]) throw new ValidationError('Recurso sem vínculo.');
    const resources = { ...(bindings.resources) };
    delete resources[resourceKey];
    const updated = await extensions.update(row.id, {
      storageJson: storageBindingsJson({ version: 1, prefix: bindings.prefix, mode: bindings.mode, resources })
    }, { etag, writeGuard: currentWriteGuard(isCurrent) });
    return updated;
  }

  return Object.freeze({ inspect, previewCreate, create, listCandidates, checkLink, bind, unbind });
}
