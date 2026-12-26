/* Destructive uninstall infrastructure only. No I/O at import, package execution,
 * ownership inference, retries, or service/host configuration changes.
 * The service supplies durable creationProof and an approved, unshared root.
 * mutationTransportFactory(guard) must run guard immediately before real dispatch
 * (including after digest acquisition) and forward signal; disable write retries.
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const LIMIT = 10000, MAX_FILE_BYTES = 10 * 1024 * 1024;
const CONTROL = 'MANIFEST-SHA256.json';
const HOST_CONTROL = 'host-config.json';
const LIST_SELECT = 'Id,Title,BaseTemplate,ItemCount,RootFolder/ServerRelativeUrl';
const ITEM_SELECT = 'Id,FileRef,FSObjType';
const FILE_SELECT = 'Exists,UniqueId,ServerRelativeUrl,ETag,Length';
const FOLDER_SELECT = 'Exists,UniqueId,ServerRelativeUrl';
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
const quote = value => encodeURIComponent(value.replaceAll("'", "''")).replaceAll("'", '%27');
const entity = response => response.data?.d ?? response.data;
const strongETag = value => typeof value === 'string' && /^"[^"\u0000-\u001f\u007f]{1,200}"$/.test(value);
function fail(code, status) {
  const error = new Error('Extension uninstall could not be verified or completed.');
  error.code = code;
  if (Number.isInteger(status)) error.status = status;
  throw error;
}
function guid(value) {
  if (typeof value !== 'string' || !GUID.test(value) || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(value)) fail('invalid-identity');
  return value.toLowerCase();
}
function path(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.length > 2000 || /[\\%?#\u0000-\u001f\u007f]/.test(value) || value.includes('//') || value !== '/' && value.endsWith('/') || value.split('/').some(part => part === '.' || part === '..')) fail('invalid-path');
  return value;
}
const inside = (value, base) => value.startsWith(`${base === '/' ? '' : base}/`);
function etag(response, data = entity(response)) {
  const value = data?.ETag ?? response.etag ?? data?.['@odata.etag'] ?? data?.['odata.etag'] ?? data?.__metadata?.etag;
  if (!strongETag(value)) fail('etag-required');
  return value;
}
async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) fail('hash-unavailable');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}
const deepest = (a, b) => b.serverRelativeUrl.split('/').length - a.serverRelativeUrl.split('/').length || a.serverRelativeUrl.localeCompare(b.serverRelativeUrl);

export function createSharePointExtensionUninstallPort({ transport, webUrl, libraryPath, mutationTransportFactory } = {}) {
  if (!transport || typeof transport.request !== 'function') throw new TypeError('transport.request must be a function.');
  if (mutationTransportFactory !== undefined && typeof mutationTransportFactory !== 'function') throw new TypeError('mutationTransportFactory must be a function.');
  const web = path(webUrl), assets = `${web === '/' ? '' : web}/SiteAssets`;
  const library = path(libraryPath ?? `${assets}/spjoomla`);
  if (!inside(library, assets)) fail('invalid-context');
  function checkClient(client) {
    if (!client || typeof client.request !== 'function') fail('invalid-mutation-transport');
    if (client.webUrl !== undefined && (client.webUrl === '' ? '/' : path(client.webUrl)) !== web) fail('invalid-context');
  }
  checkClient(transport);
  const api = `${web === '/' ? '' : web}/_api/web`;
  const listUrl = id => `${api}/lists(guid'${id}')`;
  const fileUrl = url => `${api}/GetFileByServerRelativePath(decodedurl='${quote(url)}')`;
  const folderUrl = url => `${api}/GetFolderByServerRelativePath(decodedurl='${quote(url)}')`;

  function operation(options = {}) {
    const { isCurrent, signal, onProgress, onCheckpoint } = options;
    if (isCurrent !== undefined && typeof isCurrent !== 'function') fail('invalid-current');
    if (signal !== undefined && !(signal instanceof AbortSignal)) fail('invalid-signal');
    for (const callback of [onProgress, onCheckpoint]) if (callback !== undefined && typeof callback !== 'function') fail('invalid-callback');
    const op = { signal, check() {
      if (signal?.aborted) fail('operation-aborted');
      if (isCurrent && isCurrent() !== true) fail('stale-operation');
    }, async progress(value) { op.check(); if (onProgress) await onProgress({ ...value }); op.check(); },
    async checkpoint(value) { op.check(); if (onCheckpoint) await onCheckpoint({ ...value, state: 'before-dispatch' }); op.check(); } };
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
      try { guard(); client = mutationTransportFactory(guard); checkClient(client); guard(); }
      catch (error) { controller.abort(); if (listener) op.signal.removeEventListener('abort', listener); throw error; }
      options = { ...options, signal: controller.signal };
    } else options = { cache: 'no-store', responseType: 'json', ...options, ...(op.signal ? { signal: op.signal } : {}) };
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
  function nextPath(value, root) {
    if (typeof value !== 'string' || !value || value.length > 8000 || /[\\\u0000-\u0020\u007f]/.test(value) || value.startsWith('//')) fail('incomplete-collection');
    let next = value;
    if (/^https?:\/\//i.test(next)) {
      let url;
      try { url = new URL(next); } catch { fail('incomplete-collection'); }
      if (!globalThis.location?.origin || url.origin !== globalThis.location.origin || url.username || url.password || url.hash) fail('incomplete-collection');
      next = `${url.pathname}${url.search}`;
    }
    if (!next.startsWith(`${root}?`) || next.includes('#')) fail('incomplete-collection');
    return next;
  }
  async function collection(root, select, op, top = 500) {
    const rows = [], visited = new Set();
    let advertisedCount;
    let url = `${root}?$select=${select}&$top=${top}`;
    while (url) {
      if (visited.has(url) || visited.size >= LIMIT) fail('incomplete-collection');
      visited.add(url);
      const response = await request(url, { method: 'GET' }, false, op), data = response.data;
      const page = data?.value ?? data?.d?.results;
      if (!Array.isArray(page)) fail('incomplete-collection');
      rows.push(...page);
      if (rows.length > LIMIT) fail('item-limit-exceeded');
      const next = data?.['@odata.nextLink'] ?? data?.['odata.nextLink'] ?? data?.d?.__next;
      url = next == null ? null : nextPath(next, root);
      if (url) {
        const params = new URLSearchParams(url.slice(root.length + 1)), keys = [...params.keys()];
        if (new Set(keys).size !== keys.length || keys.some(key => !['$select', '$top', '$skiptoken', '$skip'].includes(key)) || params.has('$select') && params.get('$select') !== select || params.has('$top') && params.get('$top') !== String(top) || !params.has('$skiptoken') && !params.has('$skip') || params.has('$skip') && !/^\d+$/.test(params.get('$skip'))) fail('incomplete-collection');
      }
      const count = data?.['@odata.count'] ?? data?.['odata.count'] ?? data?.d?.__count;
      if (count !== undefined && (!/^(0|[1-9]\d*)$/.test(String(count)) || Number(count) > LIMIT)) fail('incomplete-collection');
      if (count !== undefined) {
        if (advertisedCount !== undefined && advertisedCount !== Number(count)) fail('incomplete-collection');
        advertisedCount = Number(count);
      }
      await op.progress({ phase: 'enumerating', collection: root, count: rows.length });
    }
    if (advertisedCount !== undefined && advertisedCount !== rows.length) fail('incomplete-collection');
    return rows;
  }
  function bindingIdentity(binding) {
    if (!binding || !['list', 'library'].includes(binding.kind) || typeof binding.title !== 'string' || !binding.title || binding.origin !== undefined && binding.origin !== 'created') fail('invalid-binding');
    const result = { listId: guid(binding.listId), kind: binding.kind, title: binding.title, serverRelativeUrl: path(binding.serverRelativeUrl) };
    if (!inside(result.serverRelativeUrl, web)) fail('invalid-context');
    return result;
  }
  function creationProof(binding, proof) {
    if (!proof || proof.origin !== 'created' || typeof proof.operationId !== 'string' || !proof.operationId || typeof binding.componentKey !== 'string' || !binding.componentKey || typeof binding.resourceKey !== 'string' || !binding.resourceKey) fail('creation-proof-required');
    for (const key of ['componentKey', 'resourceKey', 'listId', 'kind', 'title', 'serverRelativeUrl']) if (proof[key] !== binding[key]) fail('creation-proof-conflict');
  }
  async function resourceMetadata(identity, op, missing = false) {
    const response = await request(`${listUrl(identity.listId)}?$select=${LIST_SELECT}&$expand=RootFolder`, { method: 'GET' }, missing, op);
    if (!response) return null;
    const data = entity(response);
    if (!data || guid(data.Id) !== identity.listId || data.Title !== identity.title || data.BaseTemplate !== (identity.kind === 'library' ? 101 : 100) || data.RootFolder?.ServerRelativeUrl !== identity.serverRelativeUrl) fail('resource-identity-conflict');
    if (!Number.isSafeInteger(data.ItemCount) || data.ItemCount < 0) fail('incomplete-resource');
    if (data.ItemCount > LIMIT) fail('item-limit-exceeded');
    return { ...identity, itemCount: data.ItemCount };
  }
  function item(data, identity, response = { data }) {
    if (!data || !Number.isSafeInteger(data.Id) || data.Id <= 0 || ![0, 1].includes(data.FSObjType)) fail('incomplete-item');
    const fileRef = path(data.FileRef);
    if (!inside(fileRef, identity.serverRelativeUrl)) fail('item-path-conflict');
    return { id: data.Id, etag: etag(response, data), fileRef, fsObjType: data.FSObjType };
  }
  async function resourceItems(identity, op, top = 500) {
    const rows = await collection(`${listUrl(identity.listId)}/items`, ITEM_SELECT, op, top);
    const items = rows.map(data => item(data, identity));
    if (new Set(items.map(row => row.id)).size !== items.length || new Set(items.map(row => row.fileRef.toLowerCase())).size !== items.length) fail('incomplete-collection');
    // Page/response order is not identity. Compare snapshots in stable ID order.
    return items.sort((a, b) => a.id - b.id);
  }
  async function inspectResource(binding, options = {}) {
    const identity = bindingIdentity(binding), op = operation(options);
    const metadata = await resourceMetadata(identity, op), items = await resourceItems(identity, op);
    // SP.List.ItemCount is an aggregate, not the snapshot cardinality of /items.
    // It may lag content changes. Prove the actual complete collection instead,
    // including item ETags so equal-count edits/replacements cannot pass.
    const freshItems = await resourceItems(identity, op);
    await resourceMetadata(identity, op);
    if (canonical(items) !== canonical(freshItems)) fail('resource-changed-during-read');
    const fingerprint = await sha256(new TextEncoder().encode(canonical({ ...identity, items })));
    op.check();
    return { ...metadata, itemCount: items.length, items, fingerprint };
  }
  async function absent(url, op) {
    if (await request(url, { method: 'GET' }, true, op)) fail('absence-unverified');
    return true;
  }
  async function removeResource(binding, options = {}) {
    const identity = bindingIdentity(binding);
    creationProof(binding, options.creationProof);
    if (!mutationTransportFactory) fail('dispatch-guard-required');
    const op = operation(options), inspected = await inspectResource(binding, options);
    if (options.expectedFingerprint !== undefined && (!HASH.test(options.expectedFingerprint) || options.expectedFingerprint !== inspected.fingerprint)) fail('resource-changed');
    const items = [...inspected.items].sort((a, b) => b.fileRef.split('/').length - a.fileRef.split('/').length || a.fsObjType - b.fsObjType || a.id - b.id);
    let removedItems = 0;
    for (const expected of items) {
      const url = `${listUrl(identity.listId)}/items(${expected.id})`;
      await op.checkpoint({ action: 'delete-item', listId: identity.listId, ...expected });
      await resourceMetadata(identity, op);
      if (expected.fsObjType === 1 && (await resourceItems(identity, op)).some(row => row.id !== expected.id && inside(row.fileRef, expected.fileRef))) fail('folder-not-empty');
      const response = await request(`${url}?$select=${ITEM_SELECT}`, { method: 'GET' }, false, op);
      if (canonical(item(entity(response), identity, response)) !== canonical(expected)) fail('concurrency-conflict', 412);
      await request(url, { method: 'DELETE', etag: expected.etag, headers: { 'If-Match': expected.etag } }, false, op);
      await absent(`${url}?$select=Id`, op);
      removedItems++;
      await op.progress({ phase: 'item-removed', listId: identity.listId, id: expected.id, removedItems, total: items.length });
    }
    await op.checkpoint({ action: 'recycle-resource', ...identity, removedItems });
    // Lists do not expose a usable ETag. Verify GUID/title/template/root around
    // two complete empty reads; a lagging ItemCount cannot prove emptiness.
    await resourceMetadata(identity, op);
    if ((await resourceItems(identity, op, 1)).length) fail('resource-not-empty');
    await resourceMetadata(identity, op);
    if ((await resourceItems(identity, op, 1)).length) fail('resource-not-empty');
    await resourceMetadata(identity, op);
    await request(`${listUrl(identity.listId)}/Recycle()`, { method: 'POST' }, false, op);
    await absent(`${listUrl(identity.listId)}?$select=Id`, op);
    await op.progress({ phase: 'resource-removed', ...identity, removedItems });
    return { ...identity, removedItems, recycled: true, verifiedAbsent: true };
  }

  function packageRoot(root) {
    if (!root || typeof root.id !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(root.id) || !HASH.test(root.inventoryHash ?? '') || root.immutable === false) fail('package-proof-required');
    const baseUrl = path(typeof root.baseUrl === 'string' ? root.baseUrl.replace(/\/$/, '') : root.baseUrl);
    if (!inside(baseUrl, assets) || baseUrl.toLowerCase() === library.toLowerCase() || inside(library.toLowerCase(), baseUrl.toLowerCase())) fail('invalid-package-root');
    const relative = baseUrl.slice(assets.length + 1);
    if (relative.split('/').some(segment => /^(?:releases|core)$/i.test(segment))) fail('invalid-package-root');
    return { id: root.id, baseUrl, inventoryHash: root.inventoryHash };
  }
  async function folderMetadata(url, op, missing = false) {
    const response = await request(`${folderUrl(url)}?$select=${FOLDER_SELECT}`, { method: 'GET' }, missing, op);
    if (!response) return null;
    const data = entity(response);
    if (data?.Exists !== true || data.ServerRelativeUrl !== url) fail('folder-identity-conflict');
    return { uniqueId: guid(data.UniqueId), serverRelativeUrl: url };
  }
  function fileMetadata(response, expectedUrl) {
    const data = entity(response);
    if (data?.Exists !== true || data.ServerRelativeUrl !== expectedUrl) fail('file-identity-conflict');
    const length = typeof data.Length === 'string' && /^(0|[1-9]\d*)$/.test(data.Length) ? Number(data.Length) : data.Length;
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_FILE_BYTES) fail('file-limit-exceeded');
    return { uniqueId: guid(data.UniqueId), serverRelativeUrl: expectedUrl, etag: etag(response, data), bytes: length };
  }
  async function readFile(url, op) {
    const first = fileMetadata(await request(`${fileUrl(url)}?$select=${FILE_SELECT}`, { method: 'GET' }, false, op), url);
    const response = await request(`${fileUrl(url)}/$value`, { method: 'GET', responseType: 'binary', maxResponseBytes: MAX_FILE_BYTES }, false, op);
    let bytes;
    if (ArrayBuffer.isView(response.data)) bytes = new Uint8Array(response.data.buffer, response.data.byteOffset, response.data.byteLength).slice();
    else if (response.data instanceof ArrayBuffer) bytes = new Uint8Array(response.data).slice();
    else fail('binary-response-required');
    // SharePoint binary endpoints can return a different ETag representation
    // from SP.File. Both surrounding metadata reads must match exactly.
    if (bytes.length !== first.bytes) fail('file-changed-during-read');
    const fresh = fileMetadata(await request(`${fileUrl(url)}?$select=${FILE_SELECT}`, { method: 'GET' }, false, op), url);
    if (canonical(first) !== canonical(fresh)) fail('file-changed-during-read');
    return { ...fresh, sha256: await sha256(bytes), raw: bytes };
  }
  async function packageListing(base, op) {
    const folders = [], files = [], queue = [base], paths = new Set([base.toLowerCase()]);
    for (let index = 0; index < queue.length; index++) {
      const parent = queue[index];
      for (const [kind, select] of [['Files', FILE_SELECT], ['Folders', FOLDER_SELECT]]) {
        const rows = await collection(`${folderUrl(parent)}/${kind}`, select, op);
        for (const data of rows) {
          const url = path(data?.ServerRelativeUrl);
          if (!inside(url, base) || url.slice(0, url.lastIndexOf('/')) !== parent || paths.has(url.toLowerCase())) fail('package-path-conflict');
          paths.add(url.toLowerCase());
          if (paths.size > LIMIT + 1) fail('item-limit-exceeded');
          if (kind === 'Files') files.push(fileMetadata({ data }, url));
          else {
            const folder = { uniqueId: guid(data.UniqueId), serverRelativeUrl: url };
            // Folder collection rows may omit Exists. Prove existence and the
            // same identity with a direct metadata read instead of assuming it.
            if (data.Exists !== true && (data.Exists !== undefined || canonical(await folderMetadata(url, op)) !== canonical(folder))) fail('folder-identity-conflict');
            folders.push(folder); queue.push(url);
          }
        }
      }
    }
    if (new Set([...files, ...folders].map(row => row.uniqueId)).size !== files.length + folders.length) fail('package-identity-conflict');
    return { files, folders };
  }
  async function inspectPackage(root, options = {}) {
    const identity = packageRoot(root), op = operation(options), metadata = await folderMetadata(identity.baseUrl, op);
    const listing = await packageListing(identity.baseUrl, op), control = await readFile(`${identity.baseUrl}/${CONTROL}`, op);
    if (control.sha256 !== identity.inventoryHash) fail('inventory-hash-conflict');
    let inventory;
    try { inventory = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(control.raw)); } catch { fail('invalid-inventory'); }
    if (inventory?.format !== 'spjoomla-joomla-package-v1' || !Array.isArray(inventory.files) || !inventory.files.length || inventory.files.length >= LIMIT) fail('invalid-inventory');
    const expected = new Map(), requiredFolders = new Set();
    for (const entry of inventory.files) {
      if (!entry || typeof entry.path !== 'string' || entry.path.startsWith('/') || !entry.path || [CONTROL.toLowerCase(), HOST_CONTROL].includes(entry.path.toLowerCase()) || !HASH.test(entry.sha256 ?? '') || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > MAX_FILE_BYTES) fail('invalid-inventory');
      const url = path(`${identity.baseUrl}/${entry.path}`);
      if (!inside(url, identity.baseUrl) || expected.has(url.toLowerCase())) fail('invalid-inventory');
      expected.set(url.toLowerCase(), entry);
      let parent = url.slice(0, url.lastIndexOf('/'));
      while (parent !== identity.baseUrl) { requiredFolders.add(parent.toLowerCase()); parent = parent.slice(0, parent.lastIndexOf('/')); }
    }
    const controls = new Map([[control.serverRelativeUrl, control]]);
    const hostUrl = `${identity.baseUrl}/${HOST_CONTROL}`;
    if (listing.files.some(file => file.serverRelativeUrl === hostUrl)) {
      const host = await readFile(hostUrl, op);
      let config;
      try { config = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(host.raw)); } catch { fail('invalid-host-config'); }
      const roots = config?.joomlaDiscoveryRoots;
      if (!Array.isArray(roots) || roots.length !== 1 || !roots[0] || roots[0].immutable !== true || ['id', 'baseUrl', 'inventoryHash'].some(key => roots[0][key] !== identity[key])) fail('host-config-root-conflict');
      controls.set(hostUrl, host);
    }
    if (listing.files.length !== expected.size + controls.size || listing.folders.length !== requiredFolders.size || listing.folders.some(folder => !requiredFolders.has(folder.serverRelativeUrl.toLowerCase()))) fail('package-inventory-conflict');
    const files = [];
    for (const file of listing.files) {
      const entry = expected.get(file.serverRelativeUrl.toLowerCase());
      if (!controls.has(file.serverRelativeUrl) && !entry) fail('package-inventory-conflict');
      const actual = controls.get(file.serverRelativeUrl) ?? await readFile(file.serverRelativeUrl, op);
      if (canonical(file) !== canonical(Object.fromEntries(Object.keys(file).map(key => [key, actual[key]]))) || entry && (actual.sha256 !== entry.sha256 || actual.bytes !== entry.bytes || actual.serverRelativeUrl !== `${identity.baseUrl}/${entry.path}`)) fail('package-inventory-conflict');
      const { raw, ...verified } = actual;
      files.push(verified);
    }
    const fresh = await packageListing(identity.baseUrl, op);
    if (canonical(fresh) !== canonical(listing) || canonical(await folderMetadata(identity.baseUrl, op)) !== canonical(metadata)) fail('package-changed-during-read');
    op.check();
    return { ...identity, metadata, inventory, control, files, folders: listing.folders };
  }
  async function removePackage(root, options = {}) {
    const identity = packageRoot(root);
    if (!mutationTransportFactory) fail('dispatch-guard-required');
    const op = operation(options), inspected = await inspectPackage(root, options);
    if (typeof root.fingerprint !== 'string' || !HASH.test(root.fingerprint)
      || await sha256(new TextEncoder().encode(canonical({ metadata: inspected.metadata, files: inspected.files, folders: inspected.folders }))) !== root.fingerprint) fail('package-changed');
    op.check();
    let removedFiles = 0, removedFolders = 0;
    // Keep the inventory control until all payload files have been removed.
    const files = [...inspected.files].sort((a, b) => Number(a.serverRelativeUrl.endsWith(`/${CONTROL}`)) - Number(b.serverRelativeUrl.endsWith(`/${CONTROL}`)) || deepest(a, b));
    for (const expected of files) {
      await op.checkpoint({ action: 'delete-package-file', rootId: identity.id, ...expected });
      if (canonical(await folderMetadata(identity.baseUrl, op)) !== canonical(inspected.metadata)) fail('package-identity-conflict');
      const fresh = fileMetadata(await request(`${fileUrl(expected.serverRelativeUrl)}?$select=${FILE_SELECT}`, { method: 'GET' }, false, op), expected.serverRelativeUrl);
      if (Object.keys(fresh).some(key => fresh[key] !== expected[key])) fail('concurrency-conflict', 412);
      await request(fileUrl(expected.serverRelativeUrl), { method: 'DELETE', etag: expected.etag, headers: { 'If-Match': expected.etag } }, false, op);
      await absent(`${fileUrl(expected.serverRelativeUrl)}?$select=${FILE_SELECT}`, op);
      removedFiles++;
      await op.progress({ phase: 'package-file-removed', rootId: identity.id, serverRelativeUrl: expected.serverRelativeUrl, removedFiles, total: files.length });
    }
    for (const expected of [...inspected.folders].sort(deepest).concat(inspected.metadata)) {
      await op.checkpoint({ action: 'recycle-package-folder', rootId: identity.id, ...expected });
      const contents = await packageListing(expected.serverRelativeUrl, op);
      if (contents.files.length || contents.folders.length) fail('folder-not-empty');
      if (canonical(await folderMetadata(identity.baseUrl, op)) !== canonical(inspected.metadata) || canonical(await folderMetadata(expected.serverRelativeUrl, op)) !== canonical(expected)) fail('folder-identity-conflict');
      await request(`${folderUrl(expected.serverRelativeUrl)}/Recycle()`, { method: 'POST' }, false, op);
      await absent(`${folderUrl(expected.serverRelativeUrl)}?$select=${FOLDER_SELECT}`, op);
      removedFolders++;
      await op.progress({ phase: 'package-folder-removed', rootId: identity.id, serverRelativeUrl: expected.serverRelativeUrl, removedFolders });
    }
    await verifyAbsent(root, options);
    return { ...identity, removedFiles, removedFolders, recycled: true, verifiedAbsent: true };
  }
  async function verifyAbsent(root, options = {}) {
    const identity = packageRoot(root);
    return absent(`${folderUrl(identity.baseUrl)}?$select=${FOLDER_SELECT}`, operation(options));
  }
  return Object.freeze({ inspectResource, removeResource, inspectPackage, removePackage, verifyAbsent });
}
