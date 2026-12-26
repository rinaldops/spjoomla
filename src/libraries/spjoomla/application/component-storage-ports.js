/*
 * Port de listas ESCOPADA aos vínculos verificados de um componente
 * (Ordem A fase 2): resolve `source` (key declarada em mj:storage) →
 * lists(guid'<listId>') a partir do StorageJson da própria linha — nunca
 * por título (imune a renomeação/acento). Autoridade:
 *   1. ports do HOST legado (CONFIG.componentPorts / PORTS_FACTORY) têm
 *      PRECEDÊNCIA total quando injetadas no registry (§5 inalterado);
 *   2. esta port derivativa é usada somente quando o registro não recebeu
 *      ports `lists` do host e o componente está Pronto (vínculo completo).
 * Erros preservam o contrato §5: 412 → 'concurrency-conflict'; 404 →
 * 'not-found'; falha de transporte/5xx/resposta inconclusiva →
 * 'write-uncertain' (o consumidor reconcilia por releitura — nunca replay).
 */
import { componentDefinitionsFromManifest, componentStorageBindings, componentStorageState } from '../modules/component-runtime.js';

const GUID_PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ITEMS_PAGE = 500;
const odataString = value => encodeURIComponent(value.replace(/'/g, "''")).replace(/'/g, '%27');

function fail(code, status) {
  const error = new Error('A leitura ou gravação do recurso não pôde ser concluída.');
  error.code = code;
  if (status !== undefined) error.status = status;
  throw error;
}

/** Upload exclusivo para bibliotecas declaradas e vinculadas da própria linha. */
export function createComponentStorageFilesPort({ transport } = {}) {
  if (!transport || typeof transport.request !== 'function') throw new TypeError('component storage files port requer transport.request.');
  return (row, { webUrl = '/' } = {}) => Object.freeze({
    async upload(source, name, bytes, { signal } = {}) {
      const declared = componentDefinitionsFromManifest(row).storage.find(resource => resource.key === source);
      const binding = componentStorageBindings(row)?.resources[source];
      if (row?.type !== 'Component' || declared?.kind !== 'library' || binding?.kind !== 'library' || !GUID_PATH.test(binding.listId)) fail('source-not-allowed');
      const web = webUrl === '/' ? '' : webUrl.replace(/\/+$/, '');
      const root = binding.serverRelativeUrl;
      if (typeof root !== 'string' || !root.startsWith('/') || root.startsWith('//') || (web && !root.startsWith(`${web}/`))
        || /[\\%?#\u0000-\u001f]/.test(root) || root.slice(1).split('/').some(part => !part || part === '.' || part === '..')) fail('source-not-allowed');
      if (typeof name !== 'string' || !name.trim() || name !== name.trim() || name === '.' || name === '..'
        || /[\\/%?#\u0000-\u001f]/.test(name)) fail('invalid-source');
      const request = async (url, options, write = false) => {
        try {
          const response = await transport.request(url, { ...options, signal });
          if (!Number.isInteger(response?.status) || response.status < 200 || response.status >= 300) {
            const error = new Error('Resposta de armazenamento não confirmada.');
            error.status = response?.status;
            throw error;
          }
          return response;
        } catch (error) {
          if (error?.status === 401 || error?.status === 403) fail('access-denied', error.status);
          if (error?.status === 404) fail('not-found', 404);
          if (error?.status === 412) fail('concurrency-conflict', 412);
          fail(write ? 'write-uncertain' : 'read-failed', error?.status);
        }
      };
      const infoResponse = await request(`${web}/_api/web/lists(guid'${binding.listId}')?$select=Id,BaseTemplate,RootFolder/ServerRelativeUrl&$expand=RootFolder`, { method: 'GET' });
      const info = infoResponse.data?.d ?? infoResponse.data;
      if (String(info?.Id).toLowerCase() !== binding.listId.toLowerCase() || info?.BaseTemplate !== 101 || info?.RootFolder?.ServerRelativeUrl !== root) fail('source-not-allowed');
      const url = `${root}/${name}`;
      const response = await request(`${web}/_api/web/GetFolderByServerRelativeUrl('${odataString(root)}')/Files/add(url='${odataString(name)}',overwrite=false)`, {
        method: 'POST', body: bytes, headers: { 'Content-Type': 'application/octet-stream' }
      }, true);
      const file = response.data?.d ?? response.data;
      if (file?.ServerRelativeUrl !== url) fail('write-uncertain');
      const etag = response.etag ?? file['@odata.etag'] ?? file['odata.etag'] ?? file.__metadata?.etag;
      return { url, ...(typeof etag === 'string' ? { etag } : {}) };
    }
  });
}

/** Backend resolver usado pelo runtime; port legada do host (§5) tem precedência total. */
export function createComponentStoragePortsResolver({ transport, getExtensions, webUrl, componentPorts = {}, componentPortsForRow } = {}) {
  const lists = transport?.request ? createComponentStorageListsPort({ transport, getExtensions }) : null;
  const files = lists ? createComponentStorageFilesPort({ transport }) : null;
  return async row => {
    const factoryPorts = await componentPortsForRow?.(row);
    const hostPorts = factoryPorts ?? componentPorts;
    // Native storage prevails over factory-provided lists/files for ready rows; legacy componentPorts still wins.
    if ((!factoryPorts && hostPorts.lists) || !lists || componentStorageState(row).status !== 'ready') return hostPorts;
    return { ...hostPorts, lists: lists(row, { webUrl }), files: files(row, { webUrl }) };
  };
}

/**
 * `transport` — cliente REST (createSharePointRestClient shape: request(url, options)).
 * `getExtensions` — async () => linhas atuais (mesma fonte do runtime).
 */
export function createComponentStorageListsPort({ transport, getExtensions } = {}) {
  if (!transport || typeof transport.request !== 'function') throw new TypeError('component storage lists port requer transport.request.');
  if (typeof getExtensions !== 'function') throw new TypeError('component storage lists port requer getExtensions().');

  async function bindingFor(componentRow, source) {
    if (!componentRow || componentRow.type !== 'Component') fail('invalid-source');
    if (typeof source !== 'string' || !source.trim()) fail('invalid-source');
    const key = source.trim();
    const declared = componentDefinitionsFromManifest(componentRow).storage.find(resource => resource.key === key);
    if (!declared) fail('source-not-allowed', 404);
    const bindings = componentStorageBindings(componentRow);
    const binding = bindings?.resources[key];
    if (!binding || binding.kind !== declared.kind || !GUID_PATH.test(binding.listId)) fail('source-not-allowed', 404);
    return binding.listId;
  }

  const api = (webUrl) => `${!webUrl || webUrl === '/' ? '' : webUrl}/_api/web`;

  async function listRequest(webUrl, listId, options, method, body, extraHeaders, { signal } = {}) {
    const listPath = `${api(webUrl)}/lists(guid'${listId}')/items`;
    const init = { method: method ?? 'GET', ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
    const headers = { accept: 'application/json;odata=minimalmetadata', 'Content-Type': 'application/json;odata=nometadata', ...(extraHeaders ?? {}) };
    const response = await transport.request(listPath, { ...init, headers, ...(signal !== undefined ? { signal } : {}) });
    return response;
  }

  function mapError(error, { write = true } = {}) {
    if (error?.code === 'invalid-source' || error?.code === 'source-not-allowed') return error;
    if (error?.status === 401 || error?.status === 403) return Object.assign(new Error('Acesso negado.'), { code: 'access-denied', status: error.status });
    if (error?.status === 412 || error?.code === 'concurrency-conflict') return Object.assign(new Error('Conflito de concorrência.'), { code: 'concurrency-conflict', status: 412 });
    if (error?.status === 404) return Object.assign(new Error('Não encontrado.'), { code: 'not-found', status: 404 });
    return Object.assign(new Error(write ? 'Resultado da gravação incerto; releia o registro antes de decidir nova tentativa.' : 'A leitura do recurso não pôde ser concluída.'), { code: write ? 'write-uncertain' : 'read-failed', ...(error?.status !== undefined ? { status: error.status } : {}), cause: error });
  }

  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const item = { id: raw.Id };
    const etag = raw['@odata.etag'] ?? raw['odata.etag'] ?? raw.__metadata?.etag;
    if (typeof etag === 'string') item.etag = etag;
    for (const [key, value] of Object.entries(raw)) {
      if (key === 'Id' || key === '__metadata' || key === 'odata.metadata' || key === 'odata.id' || key === 'odata.etag' || key === '@odata.etag' || key === 'odata.type' || key === 'AttachmentFiles' || key === 'ContentType') continue;
      item[key] = value;
    }
    return item;
  }

  return (componentRow, { webUrl } = {}) => Object.freeze({
    async read(source, query = {}, { signal } = {}) {
      let listId;
      try { listId = await bindingFor(componentRow, source); } catch (error) { throw mapError(error); }
      const filters = [];
      if (query.id !== undefined) {
        if (!Number.isSafeInteger(Number(query.id)) || Number(query.id) < 1) fail('invalid-id');
        filters.push(`Id eq ${Number(query.id)}`);
      }
      if (query.filter !== undefined) {
        if (typeof query.filter !== 'string' || !query.filter.trim()) fail('invalid-source');
        filters.push(`(${query.filter})`);
      }
      let url = `${api(webUrl)}/lists(guid'${listId}')/items?$top=${Math.min(Number(query.top ?? MAX_ITEMS_PAGE) || MAX_ITEMS_PAGE, MAX_ITEMS_PAGE)}`;
      if (filters.length) url += `&$filter=${encodeURIComponent(filters.join(' and '))}`;
      const select = Array.isArray(query.select) ? query.select : query.select ? [query.select] : [];
      const explicitExpand = Array.isArray(query.expand) ? query.expand : query.expand ? [query.expand] : [];
      const expand = [...new Set([...explicitExpand, ...select.filter(field => typeof field === 'string' && field.includes('/')).map(field => field.split('/')[0])])];
      if (select.length) url += `&$select=${encodeURIComponent(select.join(','))}`;
      if (expand.length) url += `&$expand=${encodeURIComponent(expand.join(','))}`;
      if (query.orderBy) url += `&$orderby=${encodeURIComponent(query.orderBy)}`;
      let response;
      try {
        response = await transport.request(url, { method: 'GET', headers: { accept: 'application/json;odata=minimalmetadata' }, ...(signal !== undefined ? { signal } : {}) });
      } catch (error) { throw mapError(error, { write: false }); }
      if (!Number.isInteger(response?.status) || response.status < 200 || response.status >= 300) throw mapError(Object.assign(new Error('reader failed'), { status: response?.status }), { write: false });
      const data = response.data;
      const page = data?.value ?? data?.d?.results;
      if (!Array.isArray(page)) fail('read-failed');
      const items = page.map(normalizeItem).filter(Boolean);
      return { items, complete: !(data?.['@odata.nextLink'] ?? data?.['odata.nextLink'] ?? data?.d?.__next) };
    },
    async create(source, item, { signal } = {}) {
      let listId;
      try { listId = await bindingFor(componentRow, source); } catch (error) { throw mapError(error); }
      if (!item || typeof item !== 'object' || Array.isArray(item)) fail('invalid-source');
      let response;
      try {
        response = await listRequest(webUrl, listId, undefined, 'POST', item, undefined, { signal });
      } catch (error) { throw mapError(error); }
      if (!Number.isInteger(response?.status) || response.status < 200 || response.status >= 300) throw mapError(Object.assign(new Error('create failed'), { status: response?.status }));
      const created = normalizeItem(response.data?.d ?? response.data);
      if (!created || !Number.isSafeInteger(created.id) || created.id < 1) fail('write-uncertain');
      return { id: created.id, etag: response.etag ?? created.etag ?? null };
    },
    async update(source, id, patch, { etag, signal } = {}) {
      let listId;
      try { listId = await bindingFor(componentRow, source); } catch (error) { throw mapError(error); }
      if (typeof etag !== 'string' || !/^"[\x21\x23-\x7e]+"$/.test(etag) || etag === '"*"') fail('etag-required');
      if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) fail('invalid-id');
      const headers = { accept: 'application/json;odata=nometadata', 'Content-Type': 'application/json;odata=nometadata', 'IF-MATCH': etag, 'X-HTTP-Method': 'MERGE' };
      let response;
      try {
        response = await transport.request(`${api(webUrl)}/lists(guid'${listId}')/items(${Number(id)})`, { method: 'POST', body: JSON.stringify(patch ?? {}), headers, ...(signal !== undefined ? { signal } : {}) });
      } catch (error) { throw mapError(error); }
      if (response?.status === 412) throw mapError(Object.assign(new Error('conflict'), { status: 412 }));
      if (!Number.isInteger(response?.status) || response.status < 200 || response.status >= 300) throw mapError(Object.assign(new Error('update failed'), { status: response?.status }));
      const etagFromHeaders = response.etag ?? response.data?.['@odata.etag'] ?? response.data?.['odata.etag'] ?? response.data?.__metadata?.etag ?? null;
      return { etag: etagFromHeaders };
    }
  });
}
