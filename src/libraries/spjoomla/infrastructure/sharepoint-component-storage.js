/*
 * Port de preparação de armazenamento de componentes externos (Ordem A fase 2).
 * Importar este módulo não faz I/O. Nada aqui adopta listas por nome:
 * criação exige dupla ausência comprovada (expectedAbsent); vínculo lê,
 * verifica e grava somente a linha da extensão — JAMAIS grava dados nas
 * listas de domínio do componente.
 *
 * O port reusa a MESMA disciplina de leitura/gravação do instalador
 * (sharepoint-installation.js): políticas de campo estritas por GUID,
 * fingerprint SHA-256 canônico de schema, ETag forte, coleções completas
 * (nextLink validado contra a MESMA raiz), erros de transporte PROPAGAM
 * (fail-closed, a UI decide a mensagem).
 */
import { LEGACY_LIST_PREFIX, createSPJoomlaSchemas, isValidListPrefix } from './spmiddle-schemas.js';

const FIELD_SELECT = 'InternalName,Title,TypeAsString,Required,Indexed,EnforceUniqueValues,Choices,DefaultValue';
const LIST_SELECT = 'Id,Title,BaseTemplate,ItemCount';
const FIELD_TYPES = Object.freeze({ Text: 2, MultilineText: 3, Number: 9, DateTime: 4, Boolean: 8, Choice: 6 });
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const strongETag = value => typeof value === 'string' && /^"[^"\u0000-\u001f\u007f]{1,200}"$/.test(value);
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
const quote = value => encodeURIComponent(value.replaceAll("'", "''"));
const entity = response => response.data?.d ?? response.data;
const RESOURCE_NAME = /^[A-Z][A-Za-z0-9]{2,79}$/;
const xml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');

function declaredPolicies(declaration) {
  if (!declaration || !['list', 'library'].includes(declaration.kind) || !Array.isArray(declaration.fields ?? [])) fail('invalid-declaration');
  const policies = (declaration.fields ?? []).map(storageFieldPolicy);
  const byName = new Map();
  for (const policy of policies) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(policy.name) || !policy.kind || byName.has(policy.name)) fail('invalid-field-declaration');
    byName.set(policy.name, policy);
  }
  if (!Array.isArray(declaration.indexes ?? [])) fail('invalid-index-declaration');
  for (const index of declaration.indexes ?? []) {
    if (!Array.isArray(index.fields) || index.fields.length !== 1) fail('unsupported-index');
    const policy = byName.get(index.fields[0]);
    if (!policy || ['Note'].includes(policy.type)) fail('unsupported-index');
    policy.indexed = true;
    policy.unique ||= index.unique === true;
  }
  return policies;
}

export const STORAGE_PREFIX_PATTERN = /^[A-Z][A-Za-z0-9]{1,19}$/;

/** Erros públicos estáveis (a UI traduz; sem detalhe de transporte). */
function fail(code, status) {
  const error = new Error('A preparação de armazenamento não pôde ser verificada ou persistida.');
  error.code = code;
  if (status !== undefined) error.status = status;
  throw error;
}
export { fail as storagePortFail };

function webPath(webUrl) {
  if (typeof webUrl !== 'string' || !webUrl.startsWith('/') || webUrl !== '/' && webUrl.endsWith('/') || /[?#\\]/.test(webUrl) || webUrl.includes('..')) fail('invalid-context');
  return webUrl;
}

function guid(value) {
  if (typeof value !== 'string' || !GUID.test(value) || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(value)) fail('invalid-list-identity');
  return value.toLowerCase();
}

async function canonicalFingerprint(value) {
  if (!globalThis.crypto?.subtle?.digest) fail('hash-unavailable');
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Política de campo a partir da DECLARAÇÃO do manifesto (spmiddle-schemas shape). */
export function storageFieldPolicy(field) {
  const indexed = field.indexed === true || field.unique === true;
  return {
    name: field.internalName,
    title: field.displayName ?? field.internalName,
    type: field.type === 'MultilineText' ? 'Note' : field.type,
    kind: FIELD_TYPES[field.type],
    required: field.required === true,
    indexed,
    unique: field.unique === true,
    choices: Array.isArray(field.choices) ? [...field.choices] : null,
    defaultValue: field.defaultValue === undefined || field.defaultValue === null ? '' : typeof field.defaultValue === 'boolean' ? field.defaultValue ? '1' : '0' : String(field.defaultValue)
  };
}

function fieldShapePolicy(field, expected) {
  const choices = Array.isArray(field.Choices) ? field.Choices : field.Choices?.results;
  const actual = {
    name: field.InternalName,
    title: field.Title ?? null,
    type: field.TypeAsString ?? null,
    required: typeof field.Required === 'boolean' ? field.Required : null,
    indexed: typeof field.Indexed === 'boolean' ? field.Indexed : null,
    unique: typeof field.EnforceUniqueValues === 'boolean' ? field.EnforceUniqueValues : null,
    choices: expected.choices ? Array.isArray(choices) && choices.every(choice => typeof choice === 'string') ? choices : null : null,
    defaultValue: !Object.hasOwn(field, 'DefaultValue') ? null : field.DefaultValue === null ? '' : typeof field.DefaultValue === 'string' ? field.DefaultValue : null
  };
  const issues = [];
  for (const property of ['title', 'type', 'required', 'indexed', 'unique', 'choices', 'defaultValue']) if (canonical(actual[property]) !== canonical(expected[property])) issues.push(`${expected.name}:${property}`);
  return { actual, issues };
}

function nextPath(value, original) {
  if (typeof value !== 'string' || !value || value.length > 4000 || /[\\\u0000-\u0020\u007f]/.test(value) || value.startsWith('//')) fail('incomplete-collection');
  let next = value;
  if (/^https?:\/\//i.test(next)) {
    const url = new URL(next);
    if (!globalThis.location?.origin || url.origin !== globalThis.location.origin || url.username || url.password || url.hash) fail('incomplete-collection');
    next = `${url.pathname}${url.search}`;
  }
  if (!next.startsWith(`${original}?`) || /%2f|%5c|%2e/i.test(next.split('?')[0])) fail('incomplete-collection');
  return next;
}

/**
 * mutationTransportFactory(writeGuard) — mesmo contrato do instalador:
 * cliente cujo fetch chama writeGuard sincronamente antes do despacho
 * real e repassa o AbortSignal. Transporte comum só permite leitura.
 */
export function createSharePointComponentStoragePort({ transport, webUrl, mutationTransportFactory, listPrefix = LEGACY_LIST_PREFIX } = {}) {
  if (!isValidListPrefix(listPrefix)) throw new TypeError('listPrefix inválido.');
  // Reserved internal lists: the eight of the installed prefix (legacy default: MiniJoomla).
  const internalTitles = new Set(Object.values(createSPJoomlaSchemas(listPrefix)).map(schema => schema.displayName));
  if (!transport || typeof transport.request !== 'function') throw new TypeError('transport.request deve ser uma função.');
  if (mutationTransportFactory !== undefined && typeof mutationTransportFactory !== 'function') throw new TypeError('mutationTransportFactory deve ser uma função.');
  const web = webPath(webUrl);
  if (transport.webUrl !== undefined) {
    // Mesma dianteira de contexto do instalador: o transporte que declara
    // webUrl aponta para a MESMA web do port (evita provisionar fora do alvo).
    const transportWeb = transport.webUrl === '' ? '/' : transport.webUrl;
    if (typeof transportWeb !== 'string' || !transportWeb.startsWith('/') || transportWeb.startsWith('//') || transportWeb.includes('..') || transportWeb.replace(/\/+$/, '') !== (web === '/' ? '' : web)) fail('invalid-context');
  }
  const api = `${web === '/' ? '' : web}/_api/web`;
  const ownCreated = new Map(); // GUID -> identidade criada POR ESTA instância

  function operation({ isCurrent, signal } = {}) {
    if (isCurrent !== undefined && typeof isCurrent !== 'function') fail('invalid-current');
    if (signal !== undefined && !(signal instanceof AbortSignal)) fail('invalid-signal');
    const op = { signal, check() {
      if (signal?.aborted) fail('operation-aborted');
      if (isCurrent !== undefined && isCurrent() !== true) fail('stale-operation');
    } };
    op.check();
    return op;
  }

  async function request(url, options, allowMissing, op) {
    op.check();
    let client = transport, controller, abortListener;
    if (options.method !== 'GET') {
      if (!mutationTransportFactory) fail('dispatch-guard-required');
      controller = new AbortController();
      const writeGuard = () => {
        try {
          op.check();
          if (controller.signal.aborted) fail('operation-aborted');
        } catch (error) { controller.abort(); throw error; }
      };
      if (op.signal) {
        abortListener = () => controller.abort();
        op.signal.addEventListener('abort', abortListener, { once: true });
      }
      try {
        writeGuard();
        client = mutationTransportFactory(writeGuard);
        if (!client || typeof client.request !== 'function') fail('invalid-mutation-transport');
        writeGuard();
      } catch (error) {
        controller.abort();
        if (abortListener) op.signal.removeEventListener('abort', abortListener);
        throw error;
      }
      options = { ...options, signal: controller.signal };
    } else if (op.signal) options = { ...options, signal: op.signal };
    let response;
    try {
      op.check();
      response = await client.request(url, options);
      op.check();
    } catch (error) {
      controller?.abort();
      op.check();
      if (allowMissing && error?.status === 404) return null;
      fail(error?.status === 412 ? 'concurrency-conflict' : 'request-failed', Number.isInteger(error?.status) ? error.status : undefined);
    } finally {
      if (abortListener) op.signal.removeEventListener('abort', abortListener);
    }
    if (allowMissing && response?.status === 404) return null;
    if (!Number.isInteger(response?.status) || response.status < 200 || response.status >= 300) fail(response?.status === 412 ? 'concurrency-conflict' : 'incomplete-response', Number.isInteger(response?.status) ? response.status : undefined);
    return response;
  }

  /** Permissão ManageLists comprovada (EffectiveBasePermissions bit 2048 Low). */
  async function ensureManageLists(op) {
    op.check();
    const response = await request(`${api}?$select=Id,Url,ServerRelativeUrl,EffectiveBasePermissions`, { method: 'GET', cache: 'no-store' }, false, op);
    const value = entity(response);
    const low = value?.EffectiveBasePermissions?.Low;
    const lowNumber = typeof low === 'string' && /^-?\d+$/.test(low) ? Number(low) : low;
    if (!Number.isSafeInteger(lowNumber) || ((lowNumber >>> 0) & 2048) !== 2048) fail('manage-lists-required');
    return true;
  }

  async function listByTitle(title, op) {
    const response = await request(`${api}/lists/getbytitle('${quote(title)}')?$select=${LIST_SELECT}`, { method: 'GET', cache: 'no-store' }, true, op);
    if (!response) return null;
    const info = entity(response);
    if (!info || typeof info !== 'object' || !GUID.test(String(info.Id))) fail('incomplete-list');
    return { id: guid(String(info.Id)), title: info.Title, template: info.BaseTemplate, itemCount: info.ItemCount };
  }

  async function rootFolderExists(serverRelativeUrl, op) {
    // Conflito de URL: a pasta raiz da lista/biblioteca (Lists/<name> ou <folder>/<name>).
    const response = await request(`${api}/GetFolderByServerRelativePath(decodedurl='${quote(serverRelativeUrl)}')?$select=Exists,ServerRelativeUrl`, { method: 'GET', cache: 'no-store' }, true, op);
    if (!response) return null;
    const value = entity(response);
    if (value?.Exists !== true) return null;
    return { serverRelativeUrl: value.ServerRelativeUrl };
  }

  async function fields(listId, op) {
    const root = `${api}/lists(guid'${listId}')/fields`;
    const result = [], visited = new Set();
    let url = `${root}?$select=${FIELD_SELECT}`;
    while (url) {
      if (visited.size >= 100 || visited.has(url)) fail('incomplete-collection');
      visited.add(url);
      const response = await request(url, { method: 'GET', cache: 'no-store' }, false, op);
      const data = response.data, page = data?.value ?? data?.d?.results;
      if (!Array.isArray(page) || data?.truncated === true || data?.complete === false || data?.d?.truncated === true || data?.d?.complete === false) fail('incomplete-collection');
      result.push(...page);
      if (result.length > 2048) fail('incomplete-collection');
      const next = data?.['@odata.nextLink'] ?? data?.['odata.nextLink'] ?? data?.d?.__next;
      url = next === undefined || next === null ? null : nextPath(next, root);
    }
    return result;
  }

  /**
   * Readback estrito do schema por GUID + fingerprint canônico — a MESMA
   * forma de inspectList do instalador, generalizada para o recurso do
   * componente. `compatible` diz se o schema REAL casa com a DECLARAÇÃO
     * (campos exigidos presentes, tipos/choices/default compatíveis; extras
     * informativos). Vínculo admite choices superset e informa índices
     * divergentes. Criação exige readback exato, inclusive Title e índices.
   */
  async function inspectResource(listId, declaration, op, strict = false) {
    const idGuid = guid(listId);
    const listResponse = await request(`${api}/lists(guid'${idGuid}')?$select=${LIST_SELECT},RootFolder/ServerRelativeUrl&$expand=RootFolder`, { method: 'GET', cache: 'no-store' }, false, op);
    const info = entity(listResponse);
    if (!info || typeof info !== 'object' || guid(String(info.Id)) !== idGuid) fail('incomplete-list');
    const serverRelativeUrl = typeof info.RootFolder?.ServerRelativeUrl === 'string' ? info.RootFolder.ServerRelativeUrl : '';
    if (declaration && declaration.kind === 'list' && info.BaseTemplate !== 100) return { exists: true, compatible: false, blocking: ['list:template'], informational: [], fingerprint: null, info: null };
    if (declaration && declaration.kind === 'library' && info.BaseTemplate !== 101) return { exists: true, compatible: false, blocking: ['list:template'], informational: [], fingerprint: null, info: null };
    const found = await fields(idGuid, op);
    const byName = new Map(found.map(field => [field.InternalName, field]));
    const blocking = [];
    const informational = [];
    const expectedFields = declaration ? declaredPolicies(declaration) : [];
    for (const expected of expectedFields) {
      const field = byName.get(expected.name);
      if (!field) { blocking.push(`${expected.name}:missing`); continue; }
      const checked = fieldShapePolicy(field, expected);
      for (const issue of checked.issues) {
        // Vínculo: indexed/unique divergentes são INFORMATIVOS (índices são
        // performance, não forma de dados — esclarecimento frente B/7); a
        // criação (configureField) continua exigindo-os no readback.
        if (!strict && (issue.endsWith(':indexed') || issue.endsWith(':unique'))) { informational.push(issue); continue; }
        if (!strict && issue.endsWith(':choices')) {
          // Esclarecimento frente B (3): as choices DECLARADAS devem estar
          // CONTIDAS nas existentes (comparação exata de cada valor).
          const rawChoices = Array.isArray(field.Choices) ? field.Choices : field.Choices?.results;
          const existing = Array.isArray(rawChoices) && rawChoices.every(choice => typeof choice === 'string') ? rawChoices : null;
          if (existing && expected.choices && expected.choices.every(choice => existing.includes(choice))) { informational.push(`${expected.name}:choices-superset`); continue; }
        }
        blocking.push(issue);
      }
    }
    for (const field of found) {
      if (!expectedFields.some(entry => entry.name === field.InternalName)) {
        const kind = field.TypeAsString ?? '';
        if (['User', 'UserMulti', 'Lookup', 'LookupMulti', 'TaxonomyFieldType', 'TaxonomyFieldTypeMulti', 'Computed', 'Attachments'].includes(kind)) informational.push(`${field.InternalName}:host-field(${kind})`);
        else informational.push(`${field.InternalName}:extra`);
      }
    }
    // Fingerprint inclui identidade e toda a forma de campo verificada.
    const fingerprintSource = { id: idGuid, title: info.Title, serverRelativeUrl, template: info.BaseTemplate, fields: found.map(field => ({ name: field.InternalName, title: field.Title ?? null, type: field.TypeAsString ?? null, required: field.Required ?? null, indexed: field.Indexed ?? null, unique: field.EnforceUniqueValues ?? null, choices: field.Choices?.results ?? field.Choices ?? null, defaultValue: field.DefaultValue ?? '' })).sort((a, b) => a.name.localeCompare(b.name)) };
    const fingerprint = await canonicalFingerprint(fingerprintSource);
    return { exists: true, compatible: blocking.length === 0, blocking, informational, fingerprint, info: { id: idGuid, title: info.Title, template: info.BaseTemplate, itemCount: info.ItemCount, serverRelativeUrl } };
  }

  async function ownEmpty(listId, op) {
    if (!ownCreated.has(guid(listId))) fail('list-not-owned');
    const response = await request(`${api}/lists(guid'${guid(listId)}')?$select=${LIST_SELECT},RootFolder/ServerRelativeUrl&$expand=RootFolder`, { method: 'GET', cache: 'no-store' }, false, op);
    const info = entity(response);
    const owned = ownCreated.get(guid(listId));
    if (!info || guid(String(info.Id)) !== guid(listId) || info.ItemCount !== 0 || info.Title !== owned.title || info.BaseTemplate !== owned.template || info.RootFolder?.ServerRelativeUrl !== owned.rootUrl) fail('list-ownership-conflict');
  }

  async function configureField(listId, expected, op) {
    const root = `${api}/lists(guid'${listId}')/fields`, url = `${root}/getbyinternalnameortitle('${quote(expected.name)}')`;
    // SharePoint returns 400 for an absent getbyinternalnameortitle field.
    // Prove absence using the complete collection, never by swallowing 400.
    const existing = (await fields(listId, op)).filter(field => field.InternalName === expected.name);
    if (existing.length > 1) fail('incomplete-field');
    let response = existing.length ? await request(`${url}?$select=${FIELD_SELECT}`, { method: 'GET', cache: 'no-store' }, false, op) : null;
    if (!response) {
      if (expected.name === 'Title' || expected.name === 'FileLeafRef') fail('incomplete-field');
      // FieldCollection.AddFieldAsXml: SP.XmlSchemaFieldCreationInformation,
      // Options=AddFieldInternalNameHint (8). Choices belong to SchemaXml;
      // mutable flags/default are applied to the field entity AFTER creation.
      // https://learn.microsoft.com/en-us/previous-versions/office/sharepoint-csom/ee537029(v=office.15)
      // REST envelope: https://github.com/pnp/pnpjs/blob/version-4/packages/sp/fields/types.ts
      const choices = expected.choices ? `<CHOICES>${expected.choices.map(choice => `<CHOICE>${xml(choice)}</CHOICE>`).join('')}</CHOICES>` : '';
      const body = { parameters: { __metadata: { type: 'SP.XmlSchemaFieldCreationInformation' }, SchemaXml: `<Field Type="${xml(expected.type)}" Name="${xml(expected.name)}" StaticName="${xml(expected.name)}" DisplayName="${xml(expected.title)}">${choices}</Field>`, Options: 8 } };
      await ownEmpty(listId, op);
      await request(`${root}/createfieldasxml`, { method: 'POST', body, headers: { 'Content-Type': 'application/json;odata=verbose' } }, false, op);
      response = await request(`${url}?$select=${FIELD_SELECT}`, { method: 'GET', cache: 'no-store' }, false, op);
    }
    const field = entity(response);
    if (!field || field.InternalName !== expected.name) fail('incomplete-field');
    const checked = fieldShapePolicy(field, expected);
    if (checked.issues.some(issue => issue.endsWith(':type') || issue.endsWith(':choices'))) fail('incompatible-created-field');
    if (checked.issues.length) {
      const offered = response.etag ?? field.ETag ?? field['odata.etag'] ?? field['@odata.etag'] ?? field.__metadata?.etag;
      if (offered != null && !strongETag(offered)) fail('etag-required');
      const body = { __metadata: { type: expected.type === 'Choice' ? 'SP.FieldChoice' : 'SP.Field' }, Title: expected.title, Required: expected.required, Indexed: expected.indexed, EnforceUniqueValues: expected.unique, DefaultValue: expected.defaultValue };
      if (offered == null) {
        const adjacent = await request(`${url}?$select=${FIELD_SELECT}`, { method: 'GET', cache: 'no-store' }, false, op);
        const adjacentField = entity(adjacent);
        const adjacentETag = adjacent.etag ?? adjacentField?.ETag ?? adjacentField?.['odata.etag'] ?? adjacentField?.['@odata.etag'] ?? adjacentField?.__metadata?.etag;
        if (canonical(adjacentField) !== canonical(field) || adjacentETag != null) fail('field-changed-during-read');
      }
      await ownEmpty(listId, op);
      await request(url, { method: offered != null ? 'MERGE' : 'POST', body, ...(offered != null ? { etag: offered } : {}), headers: { 'Content-Type': 'application/json;odata=verbose', ...(offered != null ? { 'If-Match': offered } : { 'X-HTTP-Method': 'MERGE' }) } }, false, op);
    }
    const fresh = await request(`${url}?$select=${FIELD_SELECT}`, { method: 'GET', cache: 'no-store' }, false, op);
    if (!entity(fresh) || entity(fresh).InternalName !== expected.name || fieldShapePolicy(entity(fresh), expected).issues.length) fail('unverified-created-field');
  }

  /** Cria UMA lista/biblioteca: expectedAbsent comprovado (título E pasta), sem adoção. */
  function resourceRootUrl(declaration) {
    if (!declaration || !['list', 'library'].includes(declaration.kind)) fail('invalid-declaration');
    if (declaration.folder !== undefined && declaration.folder !== '') fail('unsupported-resource-folder');
    if (declaration.prefix !== undefined && declaration.prefix !== '' && !STORAGE_PREFIX_PATTERN.test(declaration.prefix)) fail('invalid-prefix');
    const finalName = `${declaration.prefix ?? ''}${declaration.suffix}`;
    if (!RESOURCE_NAME.test(finalName) || finalName.length > 80) fail('invalid-resource-name');
    return declaration.kind === 'library'
      ? `${web === '/' ? '' : web}/${finalName}`
      : `${web === '/' ? '' : web}/Lists/${finalName}`;
  }

  async function verifyReservedResource(declaration, reservation, options = {}) {
    const op = operation(options);
    const rootUrl = resourceRootUrl(declaration);
    declaredPolicies(declaration);
    const title = `${declaration.prefix ?? ''}${declaration.suffix}`;
    if (!reservation || reservation.state !== 'reserved' || reservation.key !== declaration.key || reservation.kind !== declaration.kind || reservation.title !== title || reservation.serverRelativeUrl !== rootUrl) fail('invalid-reservation');
    const listId = guid(reservation.listId);
    const template = declaration.kind === 'library' ? 101 : 100;
    const response = await request(`${api}/lists(guid'${listId}')?$select=${LIST_SELECT},RootFolder/ServerRelativeUrl&$expand=RootFolder`, { method: 'GET', cache: 'no-store' }, false, op);
    const info = entity(response);
    if (!info || guid(String(info.Id)) !== listId || info.Title !== title || info.BaseTemplate !== template || info.RootFolder?.ServerRelativeUrl !== rootUrl || info.ItemCount !== 0) fail('reservation-identity-conflict');
    return { listId, title, template, rootUrl };
  }

  async function resumeReservedResource(declaration, reservation, options = {}) {
    const op = operation(options);
    const policies = declaredPolicies(declaration);
    await ensureManageLists(op);
    const identity = await verifyReservedResource(declaration, reservation, options);
    const { listId, title, template, rootUrl } = identity;
    ownCreated.set(listId, { title, template, rootUrl }); // Only after exact identity and empty readback.
    await ownEmpty(listId, op);
    for (const field of policies) await configureField(listId, field, op);
    const verified = await inspectResource(listId, declaration, op, true);
    if (!verified.compatible || verified.info?.itemCount !== 0 || verified.info.title !== title || verified.info.template !== template || verified.info.serverRelativeUrl !== rootUrl) fail('creation-unverified');
    return { listId, kind: declaration.kind, serverRelativeUrl: rootUrl, title, fingerprint: verified.fingerprint };
  }

  async function provisionResource(declaration, { expectedAbsent, isCurrent, signal, onReserved } = {}) {
    if (expectedAbsent !== true) fail('expected-absence-required');
    if (onReserved !== undefined && typeof onReserved !== 'function') fail('invalid-reservation-callback');
    const op = operation({ isCurrent, signal });
    // Prefixo POR COMPONENTE (decisão do coordenador): CamelCase ASCII estrito.
    // resourceRootUrl valida prefixo + nome final ANTES de qualquer I/O.
    const finalName = `${declaration.prefix ?? ''}${declaration.suffix}`;
    const rootUrl = resourceRootUrl(declaration);
    declaredPolicies(declaration); // unsupported indexes fail BEFORE any POST
    await ensureManageLists(op);
    // Conflito de título OU URL bloqueia (decisão do usuário: getbytitle e pasta raiz).
    if (await listByTitle(finalName, op)) fail('list-already-exists');
    if (await listByTitle(finalName, op)) fail('list-already-exists'); // dupla checagem adjacente
    if (await rootFolderExists(rootUrl, op)) fail('list-already-exists');
    const template = declaration.kind === 'library' ? 101 : 100;
    const response = await request(`${api}/lists`, { method: 'POST', headers: { 'Content-Type': 'application/json;odata=verbose' }, body: { __metadata: { type: 'SP.List' }, Title: finalName, BaseTemplate: template, Description: declaration.title ?? '' } }, false, op);
    const created = entity(response);
    const listId = guid(String(created?.Id ?? ''));
    if (created?.Title !== finalName || ownCreated.has(listId)) fail('invalid-list-identity');
    const reservation = { key: declaration.key, state: 'reserved', listId, kind: declaration.kind, title: finalName, serverRelativeUrl: rootUrl };
    // Persist the original POST acknowledgement before any field read/write.
    if (onReserved) await onReserved({ ...reservation });
    op.check();
    return resumeReservedResource(declaration, reservation, { isCurrent, signal });
  }

  /** Registro de listas/bibliotecas do web para candidatos de vínculo. */
  async function listRegistry({ excludeTitles = [], signal, isCurrent } = {}) {
    const op = operation({ isCurrent, signal });
    // A leitura é paginada e completa: nenhuma adoção, apenas opções.
    const internal = internalTitles;
    const root = `${api}/lists`;
    const results = [];
    const visited = new Set();
    let url = `${root}?$select=${LIST_SELECT},RootFolder/ServerRelativeUrl&$expand=RootFolder`;
    while (url) {
      if (visited.size >= 100 || visited.has(url)) fail('incomplete-collection');
      visited.add(url);
      const response = await request(url, { method: 'GET', cache: 'no-store' }, false, op);
      const data = response.data, page = data?.value ?? data?.d?.results;
      if (!Array.isArray(page) || data?.truncated === true || data?.complete === false) fail('incomplete-collection');
      for (const list of page) {
        if (!list || typeof list !== 'object' || !GUID.test(String(list.Id))) fail('incomplete-list');
        const title = typeof list.Title === 'string' ? list.Title : '';
        if (internal.has(title) || excludeTitles.includes(title)) continue;
        results.push({ id: guid(String(list.Id)), title, template: list.BaseTemplate, itemCount: list.ItemCount, serverRelativeUrl: list.RootFolder?.ServerRelativeUrl ?? '' });
      }
      const next = data?.['@odata.nextLink'] ?? data?.['odata.nextLink'] ?? data?.d?.__next;
      url = next === undefined || next === null ? null : nextPath(next, root);
    }
    return results;
  }

  return Object.freeze({
    ensureManageLists: (options = {}) => ensureManageLists(operation(options)),
    listByTitle: (title, options = {}) => listByTitle(title, operation(options)),
    inspectResource: (listId, declaration, options = {}) => inspectResource(listId, declaration, operation(options)),
    provisionResource,
    verifyReservedResource,
    resumeReservedResource,
    listRegistry,
    /** URL raiz que será usada na criação (sem I/O; valida prefixo/nome final). */
    resourceRootUrl,
    /** Conflito de URL da pasta raiz (leitura isolada, para prévia do assistente). */
    resourceUrlConflict: async (declaration, options = {}) => Boolean(await rootFolderExists(resourceRootUrl(declaration), operation(options)))
  });
}
