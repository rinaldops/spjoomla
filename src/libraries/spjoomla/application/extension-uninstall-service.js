import { BUILTIN_TEMPLATES } from './template-styles.js';

const strongETag = value => typeof value === 'string' && /^"[^"\u0000-\u001f\u007f]{1,200}"$/.test(value);
const DOMAINS = Object.freeze(['extensions', 'templates']);
// Template journals live in a reserved namespace of the shared journal folder.
// Extension keys with this prefix are blocked, since SharePoint file names are case-insensitive.
const TEMPLATE_JOURNAL_PREFIX = 'template.';
const JOURNAL_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const journalKeyFor = (domain, key) => domain === 'templates' ? `${TEMPLATE_JOURNAL_PREFIX}${key}` : key;
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
const fail = reason => { throw Object.assign(new Error('Extension uninstall could not be verified or completed.'), { reason }); };
const STORE_LOCKS = new WeakSet();

// Copy data descriptors only: caller getters/toJSON never participate in approval.
function snapshot(value, seen = new Set(), depth = 0) {
  if (value === null || ['string', 'boolean'].includes(typeof value) || typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value || typeof value !== 'object' || depth > 30 || seen.has(value)) fail('invalid-plan');
  if (![Object.prototype, Array.prototype, null].includes(Object.getPrototypeOf(value))) fail('invalid-plan');
  seen.add(value);
  const result = Array.isArray(value) ? [] : {};
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).length > 10001) fail('invalid-plan');
  for (const key of Reflect.ownKeys(descriptors)) {
    if (Array.isArray(value) && key === 'length') continue;
    const descriptor = descriptors[key];
    if (typeof key !== 'string' || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) fail('invalid-plan');
    Object.defineProperty(result, key, { value: snapshot(descriptor.value, seen, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  if (Array.isArray(value) && Object.keys(result).length !== value.length) fail('invalid-plan');
  seen.delete(value);
  return result;
}
function pick(row, fields) {
  const result = {};
  for (const key of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(row, key);
    if (descriptor && !Object.hasOwn(descriptor, 'value')) fail('invalid-record');
    if (descriptor?.value !== undefined) result[key] = snapshot(descriptor.value);
  }
  return result;
}
function json(value) {
  if (value === undefined || value === null || value === '') return {};
  const parsed = typeof value === 'string' ? JSON.parse(value) : snapshot(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail('invalid-record');
  return parsed;
}
async function hash(value) {
  if (!globalThis.crypto?.subtle) fail('hash-unavailable');
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
const sorted = rows => rows.sort((a, b) => canonical(a).localeCompare(canonical(b)));
const inside = (url, base) => typeof url === 'string' && typeof base === 'string' && (url === base.replace(/\/$/, '') || url.startsWith(`${base.replace(/\/$/, '')}/`));
const rowFields = ['id', 'key', 'type', 'title', 'etag', 'enabled', 'entryPointUrl', 'manifestJson', 'storageJson', 'native', 'core'];
const refFields = ['id', 'etag', 'title', 'extensionKey', 'enabled', 'trashed', 'path', 'parentId'];
const proofFields = ['componentKey', 'resourceKey', 'listId', 'kind', 'title', 'serverRelativeUrl', 'origin', 'operationId'];

/** Pure orchestration; no package execution or transport. journalStoreFor(key)
 * supplies an existing namespaced SharePoint journal read/write/optional withLock.
 * Port mutations must guard real dispatch and disable retries. Ownership read(key)
 * returns {receipts:[creationProof]}; optional remove(key, options) cleans up
 * only after independently verified absence. Plans contain counts/hashes, not items.
 * `domain` selects the catalog being uninstalled: 'extensions' (default) or
 * 'templates'; a plan is bound to its domain by the fingerprint.
 */
export function createExtensionUninstallService({ admin, repositories = {}, roots, uninstallPort, ownershipStore, journalStoreFor, libraryPath } = {}) {
  let busy = false;
  const issued = new Set(), journals = new Map();
  function context(isCurrent) {
    if (isCurrent !== undefined && typeof isCurrent !== 'function') fail('invalid-current');
    const guard = () => { if (isCurrent && isCurrent() !== true) fail('stale-operation'); return true; };
    return { guard, async call(fn) { guard(); const result = await fn(); guard(); return result; } };
  }
  async function rows(domain, ctx) {
    const source = repositories[domain] ?? admin?.[domain];
    if (!source) { if (domain === 'extensions') fail('catalog-unavailable'); return []; }
    // Read one beyond the accepted limit: data-core truncates a final page to
    // maxItems even when it has no nextLink, otherwise hiding catalog entries.
    const result = await ctx.call(() => typeof source.findMany === 'function' ? source.findMany({}, { maxPages: 100, maxItems: 10001, isCurrent: ctx.guard }) : source.list({ isCurrent: ctx.guard }));
    if (result?.hasNextPage || result?.complete === false || result?.truncated === true) fail('incomplete-catalog');
    const list = Array.isArray(result) ? result : result?.items;
    if (!Array.isArray(list) || list.length > 10000) fail('incomplete-catalog');
    return list.map(row => pick(row, domain === 'extensions' || domain === 'templates' ? rowFields : refFields));
  }
  async function get(domain, id, ctx) {
    try { return await ctx.call(() => admin[domain].get(id, { isCurrent: ctx.guard })); }
    catch (error) { if (error.status === 404) { ctx.guard(); return null; } throw error; }
  }
  async function individual(domain, listed, ctx) {
    const result = [];
    for (const ref of listed) {
      const row = await get(domain, ref.id, ctx);
      if (!row) fail('reference-changed');
      const current = pick(row, refFields);
      if (canonical(pick(current, refFields.filter(key => key !== 'etag'))) !== canonical(pick(ref, refFields.filter(key => key !== 'etag')))) fail('reference-changed');
      result.push(current);
    }
    return result;
  }
  async function rootView(ctx) {
    if (!roots?.inspect) fail('roots-unknown');
    const view = await ctx.call(() => roots.inspect({ isCurrent: ctx.guard }));
    if (view.status !== 'ready' || !view.configuration || !Array.isArray(view.configuration.joomlaDiscoveryRoots) || view.etag !== null && !strongETag(view.etag)) fail('roots-unknown');
    return { etag: view.etag, configuration: snapshot(view.configuration) };
  }
  function references(row, root) {
    const manifest = json(row.manifestJson);
    const revisions = [manifest.spJoomla, manifest.spJoomla?.previousRevision?.manifest?.spJoomla];
    return inside(row.entryPointUrl, root.baseUrl) || revisions.some(meta => meta && (meta.rootId === root.id || inside(meta.previousRevision?.entryPointUrl, root.baseUrl))) || canonical(manifest).includes(root.baseUrl);
  }
  async function planRoots(subject, sharing, ctx, blockers) {
    const packageRoots = { removable: [], retained: [] };
    let rootsConfig;
    try { rootsConfig = await rootView(ctx); } catch (error) { if (error.reason === 'stale-operation') throw error; blockers.push({ reason: 'roots-unknown' }); rootsConfig = null; }
    if (rootsConfig) {
      for (const root of rootsConfig.configuration.joomlaDiscoveryRoots) {
        if (!references(subject, root)) continue;
        const identity = pick(root, ['id', 'baseUrl', 'inventoryHash', 'immutable', 'discover']);
        const sharedBy = sharing.filter(row => references(row, root)).map(row => ({ id: row.id, key: row.key }));
        if (sharedBy.length) { packageRoots.retained.push({ ...identity, reason: 'shared', sharedBy: sorted(sharedBy) }); continue; }
        if (!libraryPath || inside(libraryPath, root.baseUrl) || !/^[a-f0-9]{64}$/.test(root.inventoryHash ?? '') || root.immutable === false) { packageRoots.retained.push({ ...identity, reason: 'unproven-package' }); continue; }
        try {
          const report = await ctx.call(() => uninstallPort.inspectPackage(identity, { isCurrent: ctx.guard }));
          const evidence = pick(report, ['metadata', 'files', 'folders']);
          packageRoots.removable.push({ ...identity, fingerprint: await ctx.call(() => hash(evidence)), fileCount: report.files.length, folderCount: report.folders.length });
        } catch (error) { if (error.reason === 'stale-operation') throw error; packageRoots.retained.push({ ...identity, reason: 'inventory-unverified' }); }
      }
      if (!packageRoots.removable.length && !packageRoots.retained.length) packageRoots.retained.push({ reason: 'unknown-package-root' });
    }
    return { rootsConfig, packageRoots };
  }
  // Styles are entries of the site configuration row, not rows of their own.
  function storedStyles(config) {
    const value = config?.templateStylesJson;
    if (value === undefined || value === null || value === '') return [];
    const list = typeof value === 'string' ? JSON.parse(value) : snapshot(value);
    if (!Array.isArray(list) || list.some(style => !style || typeof style !== 'object' || Array.isArray(style) || typeof style.template !== 'string' || !['string', 'number'].includes(typeof style.id))) fail('invalid-styles');
    return list;
  }
  const ownStyles = (list, key) => list.filter(style => style.template === key);
  const activeTemplateKey = config => config?.templateKey || 'default';
  async function readSiteConfig(ctx) {
    if (!admin?.siteConfig?.get) fail('site-config-unavailable');
    return ctx.call(() => admin.siteConfig.get());
  }
  async function buildExtension(extensionId, ctx) {
    const raw = await get('extensions', extensionId, ctx);
    if (!raw) fail('extension-not-found');
    const extension = pick(raw, rowFields), manifest = json(extension.manifestJson), storage = json(extension.storageJson);
    const blockers = [];
    if (!strongETag(extension.etag)) blockers.push({ reason: 'extension-etag-required' });
    if (extension.native || extension.core || /^native:/i.test(extension.entryPointUrl ?? '')) blockers.push({ reason: 'native-extension' });
    if (String(extension.key ?? '').toLowerCase().startsWith(TEMPLATE_JOURNAL_PREFIX)) blockers.push({ reason: 'journal-key-reserved' });
    const catalog = await rows('extensions', ctx), templates = await rows('templates', ctx);
    const others = catalog.filter(row => row.id !== extension.id);
    const instances = extension.type === 'Module' ? await individual('moduleInstances', (await rows('moduleInstances', ctx)).filter(row => row.extensionKey === extension.key), ctx) : [];
    const element = manifest.element;
    const menuReferences = extension.type === 'Component' && typeof element === 'string' && element ? await individual('menu', (await rows('menu', ctx)).filter(row => row.path === `/c/${element}` || row.path?.startsWith(`/c/${element}/`)), ctx) : [];
    for (const ref of [...instances, ...menuReferences]) if (!strongETag(ref.etag)) blockers.push({ reason: 'reference-etag-required', id: ref.id });
    const provided = new Set((manifest.services ?? []).map(service => service.id));
    const resourceKeys = new Set((manifest.storage ?? []).map(resource => resource.key));
    const dependents = others.filter(row => {
      if (row.enabled === false) return false;
      const candidate = json(row.manifestJson);
      return (candidate.requires ?? []).some(requirement => provided.has(requirement.service))
        || (candidate.uses ?? []).some(use => typeof element === 'string' && use.element === element && (resourceKeys.has(use.resource) || provided.has(use.service)));
    });
    if (dependents.length) blockers.push({ reason: 'active-dependents', ids: sorted(dependents.map(row => ({ id: row.id, key: row.key }))) });
    const ownedResources = [], preservedResources = [];
    const durable = ownershipStore?.read ? await ctx.call(() => ownershipStore.read(extension.key, { isCurrent: ctx.guard })) : null;
    if (durable && !Array.isArray(durable.receipts)) fail('invalid-ownership');
    const receipts = (durable?.receipts ?? []).map(proof => pick(proof, proofFields));
    const bindings = storage.resources ?? {};
    const candidates = Object.entries(bindings);
    const validProof = proof => proof.componentKey === extension.key && proof.origin === 'created' && typeof proof.operationId === 'string' && proof.operationId
      && /^[a-z][a-z0-9-]{1,39}$/.test(proof.resourceKey ?? '') && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(proof.listId ?? '')
      && ['list', 'library'].includes(proof.kind) && typeof proof.title === 'string' && proof.title && typeof proof.serverRelativeUrl === 'string' && proof.serverRelativeUrl.startsWith('/') && !proof.serverRelativeUrl.split('/').some(part => part === '..' || part === '.');
    // Unlinking never discards original ownership: include original unbound GUIDs too.
    for (const proof of receipts) if (validProof(proof) && !candidates.some(([, binding]) => binding.listId?.toLowerCase() === proof.listId.toLowerCase())) candidates.push([proof.resourceKey, proof]);
    for (const [resourceKey, value] of candidates) {
      const binding = { componentKey: extension.key, resourceKey, ...pick(value, ['listId', 'kind', 'title', 'serverRelativeUrl']) };
      const matches = receipts.filter(proof => validProof(proof) && proofFields.slice(0, 6).every(key => proof[key] === binding[key]));
      const sharedBy = others.filter(row => Object.values(json(row.storageJson).resources ?? {}).some(other => typeof other.listId === 'string' && other.listId.toLowerCase() === binding.listId?.toLowerCase())).map(row => ({ id: row.id, key: row.key }));
      if (sharedBy.length || matches.length !== 1 || value.origin === 'linked' || value.origin === 'unknown' || storage.mode === 'link' && Object.hasOwn(bindings, resourceKey)) {
        preservedResources.push({ ...binding, reason: sharedBy.length ? 'shared' : value.origin === 'linked' || storage.mode === 'link' ? 'linked' : 'unknown-ownership', sharedBy: sorted(sharedBy) });
        continue;
      }
      let report;
      try { report = await ctx.call(() => uninstallPort.inspectResource(binding, { isCurrent: ctx.guard })); }
      catch (error) { if (error.status !== 404) throw error; ctx.guard(); report = { itemCount: 0, fingerprint: 'absent', absent: true }; }
      if (!Number.isSafeInteger(report.itemCount) || report.itemCount < 0 || typeof report.fingerprint !== 'string') fail('resource-unverified');
      ownedResources.push({ ...binding, creationProof: matches[0], itemCount: report.itemCount, fingerprint: report.fingerprint, ...(report.absent ? { absent: true } : {}) });
    }
    for (const declared of manifest.storage ?? []) if (!candidates.some(([key]) => key === declared.key)) preservedResources.push({ componentKey: extension.key, resourceKey: declared.key, reason: 'unknown-unbound' });
    const { rootsConfig, packageRoots } = await planRoots(extension, [...others, ...templates], ctx, blockers);
    if (!admin?.extensions?.remove || !admin?.extensions?.update) blockers.push({ reason: 'admin-unavailable' });
    if (instances.length && !admin?.moduleInstances?.remove || menuReferences.length && !admin?.menu?.remove) blockers.push({ reason: 'reference-admin-unavailable' });
    if (packageRoots.removable.length && !roots?.remove) blockers.push({ reason: 'roots-remove-unavailable' });
    const plan = { schemaVersion: 1, domain: 'extensions', extensionId: extension.id, extension, rootsConfig, ownedResources: sorted(ownedResources), preservedResources: sorted(preservedResources), packageRoots: { removable: sorted(packageRoots.removable), retained: sorted(packageRoots.retained) }, blockers: sorted(blockers), moduleInstances: sorted(instances), menuReferences: sorted(menuReferences), dependents: sorted(dependents.map(row => pick(row, ['id', 'key', 'etag']))) };
    return { ...plan, fingerprint: await ctx.call(() => hash(plan)) };
  }
  async function buildTemplate(templateId, ctx) {
    if (!admin?.templates?.get) fail('catalog-unavailable');
    const raw = await get('templates', templateId, ctx);
    if (!raw) fail('template-not-found');
    const template = pick(raw, rowFields), blockers = [];
    if (!strongETag(template.etag)) blockers.push({ reason: 'template-etag-required' });
    if (template.native || template.core || BUILTIN_TEMPLATES.includes(template.key) || /^native:/i.test(template.entryPointUrl ?? '')) blockers.push({ reason: 'builtin-template' });
    if (!JOURNAL_KEY.test(journalKeyFor('templates', template.key))) blockers.push({ reason: 'journal-key-invalid' });
    const catalog = await rows('extensions', ctx), templates = await rows('templates', ctx);
    const sharing = [...catalog, ...templates.filter(row => row.id !== template.id)];
    let config = null, own = [], siteConfig = { templateKey: null, etag: null, stylesHash: null };
    if (!admin?.siteConfig?.get) blockers.push({ reason: 'site-config-unavailable' });
    else {
      config = await readSiteConfig(ctx);
      siteConfig = { templateKey: activeTemplateKey(config), etag: config?.etag ?? null, stylesHash: await ctx.call(() => hash(String(config?.templateStylesJson ?? ''))) };
      if (siteConfig.templateKey === template.key) blockers.push({ reason: 'default-template' });
      try { own = ownStyles(storedStyles(config), template.key); } catch { blockers.push({ reason: 'styles-invalid' }); }
    }
    const styles = { count: own.length, ids: own.map(style => String(style.id)).sort() };
    if (styles.count && !admin?.siteConfig?.save) blockers.push({ reason: 'styles-admin-unavailable' });
    if (styles.count && !strongETag(siteConfig.etag)) blockers.push({ reason: 'site-config-etag-required' });
    const { rootsConfig, packageRoots } = await planRoots(template, sharing, ctx, blockers);
    if (!admin?.templates?.remove || !admin?.templates?.update) blockers.push({ reason: 'admin-unavailable' });
    if (packageRoots.removable.length && !roots?.remove) blockers.push({ reason: 'roots-remove-unavailable' });
    const plan = { schemaVersion: 1, domain: 'templates', templateId: template.id, template, siteConfig, styles, rootsConfig, packageRoots: { removable: sorted(packageRoots.removable), retained: sorted(packageRoots.retained) }, blockers: sorted(blockers) };
    return { ...plan, fingerprint: await ctx.call(() => hash(plan)) };
  }
  const build = (domain, id, ctx) => domain === 'templates' ? buildTemplate(id, ctx) : buildExtension(id, ctx);
  async function inspect({ domain = 'extensions', id, extensionId, isCurrent } = {}) {
    if (!DOMAINS.includes(domain)) fail('invalid-domain');
    const plan = await build(domain, id !== undefined ? id : extensionId, context(isCurrent));
    issued.add(plan.fingerprint);
    return snapshot(plan);
  }
  async function uninstall({ plan: input, confirm, domain: requested, isCurrent, onProgress } = {}) {
    let acquired = false, storeLocked = false, journal, state, pending = false, effects = 0;
    try {
      if (busy) fail('busy');
      if (confirm !== true) fail('confirmation-required');
      if (onProgress !== undefined && typeof onProgress !== 'function') fail('invalid-progress');
      busy = true; acquired = true;
      const ctx = context(isCurrent), plan = snapshot(input), { fingerprint, ...body } = plan;
      if (!issued.has(fingerprint) || await ctx.call(() => hash(body)) !== fingerprint) fail('invalid-plan');
      const domain = plan.domain;
      if (!DOMAINS.includes(domain)) fail('invalid-plan');
      if (requested !== undefined && requested !== domain) fail('domain-mismatch');
      const isTemplate = domain === 'templates', record = isTemplate ? plan.template : plan.extension, subjectId = isTemplate ? plan.templateId : plan.extensionId;
      const fresh = await build(domain, subjectId, ctx);
      if (canonical(fresh) !== canonical(plan)) fail('stale-plan');
      if (plan.blockers.length) fail('blocked-plan');
      if (typeof journalStoreFor !== 'function') fail('journal-unavailable');
      const journalKey = journalKeyFor(domain, record.key);
      if (!journals.has(journalKey)) journals.set(journalKey, journalStoreFor(journalKey));
      journal = journals.get(journalKey);
      if (!journal?.read || !journal?.write) fail('journal-unavailable');
      if (STORE_LOCKS.has(journal)) fail('busy');
      STORE_LOCKS.add(journal); storeLocked = true;
      const execute = async () => {
        if (await ctx.call(() => journal.read({ isCurrent: ctx.guard }))) fail('journal-reconciliation-required');
        state = { schemaVersion: 1, operation: 'uninstall', plan: snapshot(plan), stage: 'prepared', counters: { resources: 0, items: 0, instances: 0, menus: 0, roots: 0, packages: 0, ...(isTemplate ? { styles: 0 } : {}) }, pending: null };
        const checkpoint = async () => ctx.call(() => journal.write(snapshot(state), { isCurrent: ctx.guard }));
        await checkpoint();
        const dispatch = async (stage, identity, fn) => {
          state.stage = stage; state.pending = identity;
          await checkpoint(); ctx.guard(); pending = true;
          const result = await ctx.call(fn);
          effects++; pending = false; state.pending = null;
          await checkpoint();
          return result;
        };
        const progress = async value => { if (onProgress) await ctx.call(() => onProgress(snapshot(value))); };
        let row = await get(domain, subjectId, ctx);
        if (!row || canonical(pick(row, rowFields)) !== canonical(record)) fail('stale-plan');
        if (row.enabled !== false) {
          await dispatch('quiesce', { id: row.id }, () => admin[domain].update(row.id, { enabled: false }, { etag: row.etag, isCurrent: ctx.guard, writeGuard: ctx.guard }));
          row = await get(domain, row.id, ctx);
          if (!row || row.enabled !== false || !strongETag(row.etag) || canonical(pick(row, rowFields.filter(key => !['enabled', 'etag'].includes(key)))) !== canonical(pick(record, rowFields.filter(key => !['enabled', 'etag'].includes(key))))) fail('quiesce-unverified');
        }
        const catalogETag = row.etag;
        if (isTemplate && plan.styles.count) {
          const current = await readSiteConfig(ctx), list = storedStyles(current);
          if (activeTemplateKey(current) === record.key || (current?.etag ?? null) !== plan.siteConfig.etag || canonical(ownStyles(list, record.key).map(style => String(style.id)).sort()) !== canonical(plan.styles.ids)) fail('styles-changed');
          const keep = list.filter(style => style.template !== record.key);
          await dispatch('styles', { ids: plan.styles.ids }, () => admin.siteConfig.save({ templateStylesJson: keep.length ? JSON.stringify(keep) : '' }, { etag: current.etag }));
          const after = await readSiteConfig(ctx);
          if (!strongETag(after?.etag) || after.etag === current.etag || activeTemplateKey(after) !== activeTemplateKey(current) || canonical(storedStyles(after)) !== canonical(keep)) fail('styles-removal-unverified');
          state.counters.styles = plan.styles.count; await checkpoint();
        }
        for (const resource of plan.ownedResources ?? []) {
          const { creationProof, itemCount, fingerprint: resourceHash, absent, ...binding } = resource;
          if (absent) {
            try { await ctx.call(() => uninstallPort.inspectResource(binding, { isCurrent: ctx.guard })); fail('resource-changed'); } catch (error) { if (error.status !== 404) throw error; }
            continue;
          }
          const freshResource = await ctx.call(() => uninstallPort.inspectResource(binding, { isCurrent: ctx.guard }));
          if (freshResource.fingerprint !== resourceHash || freshResource.itemCount !== itemCount) fail('resource-changed');
          const receipt = await dispatch('resources', { listId: binding.listId }, () => uninstallPort.removeResource(binding, { creationProof, expectedFingerprint: resourceHash, isCurrent: ctx.guard,
            onCheckpoint: async value => { state.pending = pick(value, ['action', 'listId', 'id', 'rootId', 'removedItems']); await checkpoint(); },
            onProgress: progress }));
          if (receipt?.verifiedAbsent !== true) fail('resource-absence-unverified');
          try { await ctx.call(() => uninstallPort.inspectResource(binding, { isCurrent: ctx.guard })); fail('resource-absence-unverified'); } catch (error) { if (error.status !== 404) throw error; }
          state.counters.resources++; state.counters.items += receipt.removedItems ?? itemCount;
          await checkpoint();
        }
        for (const [refDomain, refs, counter] of [['moduleInstances', plan.moduleInstances ?? [], 'instances'], ['menu', plan.menuReferences ?? [], 'menus']]) {
          for (const ref of refs) {
            const current = await get(refDomain, ref.id, ctx);
            if (!current || canonical(pick(current, refFields)) !== canonical(ref)) fail('reference-changed');
            await dispatch(refDomain, { id: ref.id }, () => admin[refDomain].remove(ref.id, { etag: ref.etag, isCurrent: ctx.guard, writeGuard: ctx.guard }));
            if (await get(refDomain, ref.id, ctx)) fail('reference-absence-unverified');
            state.counters[counter]++; await checkpoint();
          }
        }
        row = await get(domain, subjectId, ctx);
        if (!row || row.etag !== catalogETag || row.enabled !== false) fail('catalog-changed');
        await dispatch(isTemplate ? 'template' : 'catalog', { id: row.id }, () => admin[domain].remove(row.id, { etag: row.etag, isCurrent: ctx.guard, writeGuard: ctx.guard }));
        if (await get(domain, row.id, ctx)) fail('catalog-absence-unverified');
        let expected = plan.rootsConfig;
        for (const root of plan.packageRoots.removable) {
          const before = await rootView(ctx);
          if (canonical(before) !== canonical(expected)) fail('roots-changed');
          if ([...await rows('extensions', ctx), ...await rows('templates', ctx)].some(other => references(other, root))) fail('root-now-shared');
          const packageView = await ctx.call(() => uninstallPort.inspectPackage(root, { isCurrent: ctx.guard }));
          if (await ctx.call(() => hash(pick(packageView, ['metadata', 'files', 'folders']))) !== root.fingerprint) fail('package-changed');
          const result = await dispatch('roots-config', { rootId: root.id }, () => roots.remove({ rootId: root.id, confirm: true, expectedETag: before.etag, isCurrent: ctx.guard }));
          if (result?.status !== 'ready') fail('roots-removal-unverified');
          expected = await rootView(ctx);
          if (expected.configuration.joomlaDiscoveryRoots.some(entry => entry.id === root.id || entry.baseUrl === root.baseUrl)) fail('roots-removal-unverified');
          if (!strongETag(expected.etag) || canonical(expected.configuration.joomlaDiscoveryRoots) !== canonical(before.configuration.joomlaDiscoveryRoots.filter(entry => entry.id !== root.id))
            || Object.values(expected.configuration.moduleStyles ?? {}).some(styles => styles.some(url => inside(url, root.baseUrl)))
            || Object.values(expected.configuration.moduleStyleRevisions ?? {}).some(revisions => Object.entries(revisions).some(([url, styles]) => inside(url, root.baseUrl) || styles.some(style => inside(style, root.baseUrl))))) fail('roots-removal-unverified');
          state.counters.roots++; await checkpoint();
          if ([...await rows('extensions', ctx), ...await rows('templates', ctx)].some(other => references(other, root))) fail('root-now-shared');
          const receipt = await dispatch('package', { rootId: root.id }, () => uninstallPort.removePackage(root, { isCurrent: ctx.guard, onProgress: progress,
            onCheckpoint: async value => { state.pending = pick(value, ['action', 'rootId', 'removedFiles', 'removedFolders']); await checkpoint(); } }));
          if (receipt?.verifiedAbsent !== true || await ctx.call(() => uninstallPort.verifyAbsent(root, { isCurrent: ctx.guard })) !== true) fail('package-absence-unverified');
          state.counters.packages++; await checkpoint();
        }
        if (await get(domain, subjectId, ctx)) fail('final-readback-failed');
        if (isTemplate && plan.styles.count) {
          const final = await readSiteConfig(ctx);
          if (ownStyles(storedStyles(final), record.key).length || activeTemplateKey(final) === record.key) fail('final-readback-failed');
        }
        for (const resource of plan.ownedResources ?? []) {
          try { await ctx.call(() => uninstallPort.inspectResource(resource, { isCurrent: ctx.guard })); fail('final-readback-failed'); } catch (error) { if (error.status !== 404) throw error; }
        }
        for (const ref of plan.moduleInstances ?? []) if (await get('moduleInstances', ref.id, ctx)) fail('final-readback-failed');
        for (const ref of plan.menuReferences ?? []) if (await get('menu', ref.id, ctx)) fail('final-readback-failed');
        if (canonical(await rootView(ctx)) !== canonical(expected)) fail('final-readback-failed');
        for (const root of plan.packageRoots.removable) if (await ctx.call(() => uninstallPort.verifyAbsent(root, { isCurrent: ctx.guard })) !== true) fail('final-readback-failed');
        if (!isTemplate && ownershipStore?.remove && plan.ownedResources.length && !plan.preservedResources.some(resource => resource.listId)) await dispatch('ownership-cleanup', { componentKey: plan.extension.key }, () => ownershipStore.remove(plan.extension.key, { expectedReceipts: plan.ownedResources.map(resource => resource.creationProof), isCurrent: ctx.guard }));
        state.stage = 'done'; await checkpoint();
        await ctx.call(() => journal.write(null, { isCurrent: ctx.guard }));
        issued.delete(plan.fingerprint);
        if (isTemplate) return { status: plan.packageRoots.retained.length ? 'retained' : 'complete', domain, verifiedAbsent: true, retainedRoots: plan.packageRoots.retained, counters: snapshot(state.counters), fingerprint: plan.fingerprint };
        return { status: plan.preservedResources.length || plan.packageRoots.retained.length ? 'retained' : 'complete', verifiedAbsent: true, fullDataUninstall: !plan.preservedResources.length, preservedResources: plan.preservedResources, retainedRoots: plan.packageRoots.retained, counters: snapshot(state.counters), fingerprint: plan.fingerprint };
      };
      return await (typeof journal.withLock === 'function' ? journal.withLock(execute) : execute());
    } catch (error) {
      return { status: pending ? 'uncertain' : effects ? 'partial' : 'blocked', reason: error.reason ?? error.code ?? 'operation-failed', fingerprint: state?.plan.fingerprint ?? null, counters: state ? snapshot(state.counters) : null, reconciliationRequired: pending || effects > 0 };
    } finally { if (storeLocked) STORE_LOCKS.delete(journal); if (acquired) busy = false; }
  }
  return Object.freeze({ inspect, uninstall });
}
