/* Core (CMS) uninstall infrastructure. Importing this module does no I/O.
 * Lists are addressed ONLY by the GUID recorded in installation.json and are
 * checked against the declared title/template before every removal. Removal is
 * always SharePoint's recycle bin (never a permanent delete) and each step is
 * verified by readback. The caller supplies the approved descriptors.
 * mutationTransportFactory(guard) must run guard immediately before real
 * dispatch (also after digest acquisition) and forward the AbortSignal.
 */
import { validateInstallationConfiguration } from './sharepoint-installation.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_JSON_BYTES = 256 * 1024;
const SAMPLE_ITEMS = 25;
const LIST_SELECT = 'Id,Title,BaseTemplate,ItemCount';
const FILE_SELECT = 'Exists,ServerRelativeUrl,ETag';
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
const quote = value => encodeURIComponent(value.replaceAll("'", "''")).replaceAll("'", '%27');
const entity = response => response.data?.d ?? response.data;
const strongETag = value => typeof value === 'string' && /^"[^"\u0000-\u001f\u007f]{1,200}"$/.test(value);

function fail(code, status) {
  const error = new Error('A desinstalação do núcleo não pôde ser verificada ou concluída.');
  error.code = code;
  if (Number.isInteger(status)) error.status = status;
  throw error;
}
function guid(value) {
  if (typeof value !== 'string' || !GUID.test(value) || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(value)) fail('invalid-identity');
  return value.toLowerCase();
}
function path(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.length > 1000 || /[\\%?#:'"<>\u0000-\u0020\u007f]/.test(value) || value.includes('//') || value !== '/' && value.endsWith('/') || value.split('/').some(part => part === '.' || part === '..')) fail('invalid-context');
  return value;
}
function etagOf(response) {
  const data = entity(response);
  const value = data?.ETag ?? response.etag ?? data?.['odata.etag'] ?? data?.['@odata.etag'] ?? data?.__metadata?.etag;
  if (!strongETag(value)) fail('etag-required');
  return value;
}

export function createSharePointCoreUninstallPort({ transport, webUrl, libraryPath, mutationTransportFactory } = {}) {
  if (!transport || typeof transport.request !== 'function') throw new TypeError('transport.request deve ser uma função.');
  if (mutationTransportFactory !== undefined && typeof mutationTransportFactory !== 'function') throw new TypeError('mutationTransportFactory deve ser uma função.');
  const web = path(webUrl), siteAssets = `${web === '/' ? '' : web}/SiteAssets`;
  const library = path(libraryPath ?? `${siteAssets}/spjoomla`);
  if (!library.startsWith(`${siteAssets}/`)) fail('invalid-context');
  const sameWeb = client => client.webUrl === undefined || (client.webUrl === '' ? '/' : path(client.webUrl)) === web;
  if (!sameWeb(transport)) fail('invalid-context');
  const api = `${web === '/' ? '' : web}/_api/web`;
  const listUrl = id => `${api}/lists(guid'${id}')`;
  const fileUrl = serverRelativeUrl => `${api}/GetFileByServerRelativePath(decodedurl='${quote(serverRelativeUrl)}')`;
  const configPath = `${library}/installation.json`;
  const extensionsHostPath = `${library}/extensions-host.json`;

  function operation({ isCurrent, signal, onCheckpoint } = {}) {
    if (isCurrent !== undefined && typeof isCurrent !== 'function') fail('invalid-current');
    if (signal !== undefined && !(signal instanceof AbortSignal)) fail('invalid-signal');
    if (onCheckpoint !== undefined && typeof onCheckpoint !== 'function') fail('invalid-callback');
    const op = {
      signal,
      check() {
        if (signal?.aborted) fail('operation-aborted');
        if (isCurrent && isCurrent() !== true) fail('stale-operation');
      },
      async checkpoint(value) { op.check(); if (onCheckpoint) await onCheckpoint({ ...value, state: 'before-dispatch' }); op.check(); }
    };
    op.check();
    return op;
  }

  async function request(url, options, allowMissing, op) {
    op.check();
    let client = transport, controller, listener;
    if (options.method !== 'GET') {
      if (!mutationTransportFactory) fail('dispatch-guard-required');
      controller = new AbortController();
      const guard = () => { try { op.check(); if (controller.signal.aborted) fail('operation-aborted'); } catch (error) { controller.abort(); throw error; } };
      if (op.signal) { listener = () => controller.abort(); op.signal.addEventListener('abort', listener, { once: true }); }
      try {
        guard(); client = mutationTransportFactory(guard);
        if (!client || typeof client.request !== 'function' || !sameWeb(client)) fail('invalid-mutation-transport');
        guard();
      } catch (error) { controller.abort(); if (listener) op.signal.removeEventListener('abort', listener); throw error; }
      options = { ...options, signal: controller.signal };
    } else if (op.signal) options = { ...options, signal: op.signal };
    let response;
    try { op.check(); response = await client.request(url, options); op.check(); }
    catch (error) {
      controller?.abort(); op.check();
      if (allowMissing && error?.status === 404) return null;
      if (['stale-operation', 'operation-aborted'].includes(error?.code)) throw error;
      fail(error?.status === 412 ? 'concurrency-conflict' : 'request-failed', error?.status);
    } finally { if (listener) op.signal.removeEventListener('abort', listener); }
    if (allowMissing && response?.status === 404) return null;
    if (!Number.isInteger(response?.status) || response.status < 200 || response.status >= 300) fail(response?.status === 412 ? 'concurrency-conflict' : 'request-failed', response?.status);
    if (response.complete === false || response.truncated === true || entity(response)?.complete === false || entity(response)?.truncated === true) fail('incomplete-response');
    return response;
  }

  function descriptorOf(input) {
    if (!input || typeof input !== 'object' || typeof input.domain !== 'string' || typeof input.title !== 'string' || !input.title || !Number.isSafeInteger(input.template)) fail('invalid-descriptor');
    return { domain: input.domain, listId: guid(input.listId), title: input.title, template: input.template };
  }

  // A missing GUID is a 404; any other mismatch is an identity conflict, never adoption.
  async function inspectList(input, options = {}) {
    const wanted = descriptorOf(input), op = operation(options);
    const meta = await request(`${listUrl(wanted.listId)}?$select=${LIST_SELECT}`, { method: 'GET', cache: 'no-store' }, true, op);
    if (!meta) return null;
    const info = entity(meta);
    if (!info || guid(info.Id) !== wanted.listId || info.Title !== wanted.title || info.BaseTemplate !== wanted.template || !Number.isSafeInteger(info.ItemCount) || info.ItemCount < 0) fail('resource-identity-conflict');
    const page = await request(`${listUrl(wanted.listId)}/items?$select=Id,Title&$top=${SAMPLE_ITEMS}`, { method: 'GET', cache: 'no-store' }, false, op);
    const data = page.data, rows = data?.value ?? data?.d?.results;
    if (!Array.isArray(rows) || rows.length > SAMPLE_ITEMS) fail('incomplete-collection');
    const more = (data?.['@odata.nextLink'] ?? data?.['odata.nextLink'] ?? data?.d?.__next) != null;
    const items = rows.map(row => {
      if (!row || !Number.isSafeInteger(row.Id) || row.Id <= 0) fail('incomplete-item');
      return { id: row.Id, title: typeof row.Title === 'string' ? row.Title.slice(0, 200) : '' };
    });
    // SP.List.ItemCount can lag: the enumerated collection decides emptiness.
    const itemCount = more ? Math.max(info.ItemCount, items.length + 1) : items.length;
    const fresh = entity(await request(`${listUrl(wanted.listId)}?$select=${LIST_SELECT}`, { method: 'GET', cache: 'no-store' }, false, op));
    if (!fresh || guid(fresh.Id) !== wanted.listId || fresh.Title !== wanted.title || fresh.BaseTemplate !== wanted.template) fail('resource-changed-during-read');
    op.check();
    return { ...wanted, itemCount, items, hasMore: more, fingerprint: canonical({ ...wanted, itemCount, items: items.map(item => item.id) }) };
  }

  async function recycleList(input, { expectedFingerprint, maxItems = 0, ...options } = {}) {
    const wanted = descriptorOf(input);
    if (!Number.isSafeInteger(maxItems) || maxItems < 0 || maxItems > 1) fail('invalid-options');
    if (!mutationTransportFactory) fail('dispatch-guard-required');
    const op = operation(options);
    const found = await inspectList(wanted, options);
    if (!found) return { ...wanted, recycled: false, alreadyAbsent: true, verifiedAbsent: true };
    if (expectedFingerprint !== undefined && found.fingerprint !== expectedFingerprint) fail('resource-changed');
    if (found.itemCount > maxItems) fail('list-not-empty');
    await op.checkpoint({ action: 'recycle-list', domain: wanted.domain, listId: wanted.listId, title: wanted.title });
    const again = await inspectList(wanted, options);
    if (!again || again.fingerprint !== found.fingerprint) fail('resource-changed');
    await request(`${listUrl(wanted.listId)}/Recycle()`, { method: 'POST' }, false, op);
    if (await request(`${listUrl(wanted.listId)}?$select=Id`, { method: 'GET', cache: 'no-store' }, true, op)) fail('absence-unverified');
    return { ...wanted, recycled: true, alreadyAbsent: false, verifiedAbsent: true };
  }

  async function fileMetadata(serverRelativeUrl, op) {
    const response = await request(`${fileUrl(serverRelativeUrl)}?$select=${FILE_SELECT}`, { method: 'GET', cache: 'no-store' }, true, op);
    if (!response) return null;
    const data = entity(response);
    if (data?.Exists !== true || data.ServerRelativeUrl !== serverRelativeUrl) fail('incomplete-configuration');
    return { etag: etagOf(response) };
  }
  async function readJson(serverRelativeUrl, op) {
    const first = await fileMetadata(serverRelativeUrl, op);
    if (!first) return null;
    const response = await request(`${fileUrl(serverRelativeUrl)}/$value`, { method: 'GET', cache: 'no-store' }, false, op);
    if (response.etag != null && (!strongETag(response.etag) || response.etag !== first.etag)) fail('configuration-changed-during-read');
    let value = response.data;
    if (typeof value === 'string') {
      if (new TextEncoder().encode(value).length > MAX_JSON_BYTES) fail('invalid-data');
      try { value = JSON.parse(value); } catch { return { etag: first.etag, value: undefined }; }
    }
    const fresh = await fileMetadata(serverRelativeUrl, op);
    if (!fresh || fresh.etag !== first.etag) fail('configuration-changed-during-read');
    return { etag: first.etag, value };
  }

  async function readConfiguration(options = {}) {
    const op = operation(options), file = await readJson(configPath, op);
    if (!file) return { exists: false, etag: null, configuration: null };
    if (file.value === undefined) fail('unsupported-configuration');
    const configuration = validateInstallationConfiguration(file.value, { webUrl: web, libraryPath: library });
    return { exists: true, etag: file.etag, configuration };
  }

  // Read-only view of the extension roots file; its content is never changed here.
  async function readExtensionRoots(options = {}) {
    const op = operation(options), file = await readJson(extensionsHostPath, op);
    if (!file) return { exists: false, valid: true, roots: [], moduleStyleCount: 0 };
    const value = file.value;
    const valid = value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.joomlaDiscoveryRoots) && value.moduleStyles && typeof value.moduleStyles === 'object' && !Array.isArray(value.moduleStyles);
    if (!valid) return { exists: true, valid: false, roots: [], moduleStyleCount: 0 };
    return { exists: true, valid: true, roots: value.joomlaDiscoveryRoots.map(root => ({ id: typeof root?.id === 'string' ? root.id.slice(0, 100) : '', baseUrl: typeof root?.baseUrl === 'string' ? root.baseUrl.slice(0, 500) : '' })), moduleStyleCount: Object.keys(value.moduleStyles).length };
  }

  async function recycleConfiguration({ etag, ...options } = {}) {
    if (!strongETag(etag)) fail('etag-required');
    if (!mutationTransportFactory) fail('dispatch-guard-required');
    const op = operation(options), current = await fileMetadata(configPath, op);
    if (!current) return { recycled: false, alreadyAbsent: true, verifiedAbsent: true };
    if (current.etag !== etag) fail('concurrency-conflict', 412);
    await op.checkpoint({ action: 'recycle-configuration', serverRelativeUrl: configPath });
    const fresh = await fileMetadata(configPath, op);
    if (!fresh || fresh.etag !== etag) fail('concurrency-conflict', 412);
    await request(`${fileUrl(configPath)}/recycle()`, { method: 'POST', etag, headers: { 'If-Match': etag } }, false, op);
    if (await fileMetadata(configPath, op)) fail('absence-unverified');
    return { recycled: true, alreadyAbsent: false, verifiedAbsent: true };
  }

  return Object.freeze({ webUrl: web, libraryPath: library, configurationPath: configPath, inspectList, recycleList, readConfiguration, readExtensionRoots, recycleConfiguration });
}
