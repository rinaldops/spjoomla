import { normalizeParamDefinitions } from '../application/declared-params.js';

/*
 * Runtime de componentes externos (CONTRATO-COMPONENTES-EXTERNOS §§3/4).
 * Loader por APLICAÇÃO (createApplication) — cache de import por
 * (key, entryPointUrl): upgrade/rollback trocam a URL (raízes por revisão
 * publicam URLs distintas), então a revisão nova NUNCA herda o module cache
 * da antiga (achado C3). Valida exports ANTES de ativar rotas/páginas:
 * falta de view declarada = capacidade desativada com aviso, shell íntegro.
 */
export const COMPONENT_PUBLIC_ERROR = 'Não foi possível carregar este componente.';
export const COMPONENT_ROUTE_PREFIX = /^\/c\/(com_[a-z][a-z0-9_]{2,39})\/([^/].*)?$/;
const safeReport = (onError, details) => {
  try {
    const result = onError(details);
    if (result && typeof result.then === 'function') void Promise.resolve(result).catch(() => {});
  } catch { /* Diagnostics cannot interrupt component loading. */ }
};

function validateComponentExports(definitions, module) {
  const component = module?.default ?? module;
  if (!component || typeof component !== 'object') return { component: null, error: 'export default ausente' };
  const views = component.views && typeof component.views === 'object' && !Array.isArray(component.views) ? component.views : null;
  const errors = [];
  if (!Array.isArray(definitions.params)) errors.push('definições de parâmetros inválidas');
  if (definitions.routes.length && !views) errors.push('manifesto declara rotas mas o entrypoint não exporta views');
  for (const route of definitions.routes) {
    if (!views || typeof views[route.view] !== 'function') errors.push(`view "${route.view}" não exportada`);
  }
  const adminPages = Array.isArray(component.adminPages) ? component.adminPages : null;
  if (definitions.adminPages.length && !adminPages) errors.push('manifesto declara páginas administrativas mas o entrypoint não exporta adminPages');
  for (const declared of definitions.adminPages) {
    const page = adminPages?.find((entry) => entry && entry.id === declared.id);
    if (!page || typeof page.render !== 'function') errors.push(`página administrativa "${declared.id}" não exportada`);
  }
  const services = Array.isArray(component.services) ? component.services : null;
  if (definitions.services.length && !services) errors.push('manifesto declara serviços mas o entrypoint não exporta services');
  for (const declared of definitions.services) {
    const service = services?.find((entry) => entry && entry.id === declared.id);
    if (!service || typeof service.create !== 'function' || Number(service.api) !== declared.api) errors.push(`serviço "${declared.id}" não exportado com a api declarada`);
  }
  if (errors.length) return { component: null, error: errors[0] };
  return { component, error: null };
}

export function createComponentRuntime({ importModule, onError = () => {}, services = null } = {}) {
  if (typeof importModule !== 'function') throw new TypeError('component runtime requer importModule.');
  const cache = new Map(); // `${key}\n${entryPointUrl}` -> Promise<{component, error}>
  const epochs = new Map();
  let revision = 0; // cancelamento latest-wins: navegação obsoleta não monta bind

  function invalidate(key) {
    revision += 1;
    if (key) epochs.set(key, (epochs.get(key) ?? 0) + 1);
    else for (const token of cache.keys()) {
      const owner = token.slice(0, token.indexOf('\n'));
      epochs.set(owner, (epochs.get(owner) ?? 0) + 1);
    }
    for (const token of [...cache.keys()]) if (!key || token.startsWith(`${key}\n`)) cache.delete(token);
  }

  function load(row) {
    const token = `${row.key}\n${row.entryPointUrl}`;
    const epoch = epochs.get(row.key) ?? 0;
    if (!cache.has(token)) {
      cache.set(token, (async () => {
        try {
          const module = await importModule(row.entryPointUrl);
          if ((epochs.get(row.key) ?? 0) !== epoch || cache.get(token) === undefined) return { component: null, error: 'stale' };
          const definitions = componentDefinitionsFromManifest(row);
          const validated = validateComponentExports(definitions, module);
          if (validated.error) {
            safeReport(onError, { key: row.key, phase: 'component-exports', error: new Error(validated.error) });
            return { component: null, error: validated.error };
          }
          return { component: validated.component, error: null };
        } catch (error) {
          safeReport(onError, { key: row.key, phase: 'component-import', error: error instanceof Error ? error : new Error(String(error)) });
          return { component: null, error: 'import' };
        }
      })());
    }
    return cache.get(token);
  }

  function clear() { invalidate(); }

  return Object.freeze({ load, invalidate, clear, exports: { validateComponentExports }, get revision() { return revision; } });
}

/*
 * Dados puros do envelope ManifestJson (o site/admin leem rotas/admin/
 * services SEM importar o entrypoint). Linha inválida => listas vazias
 * (runtime informa estado honesto, nunca derruba a navegação do shell).
 */
export function componentDefinitionsFromManifest(row) {
  let manifest = {};
  try {
    const data = JSON.parse(row?.manifestJson ?? '{}');
    if (data && typeof data === 'object' && !Array.isArray(data)) manifest = data;
  } catch { manifest = {}; }
  const routes = Array.isArray(manifest.routes) ? manifest.routes.filter((route) => route && typeof route === 'object' && typeof route.path === 'string' && typeof route.view === 'string') : [];
  const adminPages = Array.isArray(manifest.adminPages) ? manifest.adminPages.filter((page) => page && typeof page === 'object' && typeof page.id === 'string') : [];
  const services = Array.isArray(manifest.services) ? manifest.services.filter((service) => service && typeof service === 'object' && typeof service.id === 'string') : [];
  const storage = Array.isArray(manifest.storage) ? manifest.storage.filter((resource) => resource && typeof resource === 'object' && typeof resource.key === 'string' && typeof resource.suffix === 'string' && (resource.kind === 'list' || resource.kind === 'library')) : [];
  const spJoomla = manifest.spJoomla && typeof manifest.spJoomla === 'object' && !Array.isArray(manifest.spJoomla) ? manifest.spJoomla : {};
  let params;
  try { params = normalizeParamDefinitions(manifest.params); } catch { params = null; }
  return {
    element: typeof manifest.element === 'string' ? manifest.element : '',
    styles: Array.isArray(spJoomla.styles) ? spJoomla.styles : Array.isArray(manifest.styles) ? manifest.styles : [],
    routes: routes.map((route) => ({ path: route.path, view: route.view, menu: route.menu === true })),
    adminPages: adminPages.map((page) => ({ id: page.id, title: typeof page.title === 'string' ? page.title : page.id })),
    services: services.map((service) => ({ id: service.id, api: Number(service.api) })),
    storage: storage.map((resource) => ({
      kind: resource.kind, key: resource.key, suffix: resource.suffix,
      title: typeof resource.title === 'string' ? resource.title : resource.suffix,
      ...(resource.folder !== undefined && typeof resource.folder === 'string' ? { folder: resource.folder } : {}),
      fields: Array.isArray(resource.fields) ? resource.fields : [],
      indexes: Array.isArray(resource.indexes) ? resource.indexes : []
    })),
    params
  };
}

/*
 * Vínculos de armazenamento (StorageJson, schemaVersion 4): parse ESTRITO
 * por dados próprios; corrompido/não-objeto => null (nunca vira defaultValue
 * inventado). Forma: { version, prefix, mode, resources: { key: { listId,
 * kind, serverRelativeUrl, title, fingerprint } } }.
 */
const BINDING_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function componentStorageBindings(row) {
  let value = null;
  const raw = ownDataString(row?.storageJson);
  if (raw) {
    try { value = JSON.parse(raw); } catch { return null; }
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1) return null;
  } else return null;
  const resources = value.resources;
  if (resources === undefined || resources === null) return null;
  if (typeof resources !== 'object' || Array.isArray(resources)) return null;
  const normalized = {};
  for (const [key, binding] of Object.entries(resources)) {
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(key)) return null;
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return null;
    if (typeof binding.listId !== 'string' || !BINDING_GUID.test(binding.listId)) return null;
    if (binding.kind !== 'list' && binding.kind !== 'library') return null;
    if (typeof binding.serverRelativeUrl !== 'string' || !binding.serverRelativeUrl.startsWith('/') || binding.serverRelativeUrl.startsWith('//') || /[?#\\]/.test(binding.serverRelativeUrl) || binding.serverRelativeUrl.includes('..')) return null;
    if (typeof binding.title !== 'string' || !binding.title) return null;
    if (typeof binding.fingerprint !== 'string' || !binding.fingerprint) return null;
    normalized[key] = { listId: binding.listId.toLowerCase(), kind: binding.kind, serverRelativeUrl: binding.serverRelativeUrl, title: binding.title, fingerprint: binding.fingerprint };
  }
  return Object.freeze({
    prefix: typeof value.prefix === 'string' ? value.prefix : '',
    mode: value.mode === 'create' || value.mode === 'link' ? value.mode : '',
    resources: Object.freeze(normalized)
  });
}

function ownDataString(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return '';
  return value.trim();
}

/** Mensagem pública fixa do site (decisão do usuário: sem CTA, sem gravações). */
export const COMPONENT_AWAITS_CONFIGURATION_MESSAGE = 'Este componente aguarda configuração pelo administrador.';

/*
 * Estado DERIVADO de armazenamento (Ordem A fase 2): o painel/site calculam
 * por dados — nada persistido como coluna de estado.
 *   'none'     — componente sem storage declarado (ciclo atual, sem mudança)
 *   'waiting'  — storage declarado, vínculos ausentes/incompletos
 *   'ready'    — todos os recursos declarados possuem vínculo persistido
 * `failed` (vínculo presente mas readback divergente) é detectado na
 * VERIFICAÇÃO (serviço de preparação/verificação), não por dados puros.
 */
export function componentStorageState(row, verification = null) {
  const declared = componentDefinitionsFromManifest(row).storage;
  if (!declared.length) return { status: 'none', missing: [] };
  const bindings = componentStorageBindings(row);
  const missing = declared.filter((resource) => bindings?.resources[resource.key]?.kind !== resource.kind).map((resource) => resource.key);
  if (missing.length) return { status: 'waiting', missing };
  const mismatched = verification ? declared.filter((resource) => {
    const verdict = verification[resource.key];
    return !verdict || verdict.ok !== true;
  }).map((resource) => resource.key) : [];
  if (mismatched.length) return { status: 'failed', missing: [], mismatched };
  return { status: 'ready', missing: [] };
}

/** CSS declarado, com ownership por instância de aplicação e revisão. */
export function createComponentStyles({ documentRef, onError = () => {} } = {}) {
  const links = new Map();
  function apply(row) {
    const definitions = row ? componentDefinitionsFromManifest(row) : null;
    const wanted = new Set();
    if (definitions) {
      const base = new URL(documentRef?.baseURI ?? 'http://localhost/');
      for (const style of definitions.styles) {
        if (typeof style !== 'string') continue;
        try {
          const url = new URL(style, base);
          if (!['http:', 'https:'].includes(url.protocol) || url.origin !== base.origin || !url.pathname.endsWith('.css')) continue;
          wanted.add(url.href);
        } catch { /* Invalid persisted style is ignored with a diagnostic below. */ }
      }
      if (wanted.size !== definitions.styles.length) safeReport(onError, { key: row.key, phase: 'component-styles', error: new Error('URL de estilo inválida ou não aprovada') });
    }
    for (const [url, link] of links) if (!wanted.has(url)) { link.remove(); links.delete(url); }
    if (!documentRef?.head?.appendChild || typeof documentRef.createElement !== 'function') return;
    for (const url of wanted) if (!links.has(url)) {
      const link = documentRef.createElement('link');
      link.rel = 'stylesheet';
      link.href = url;
      link.setAttribute?.('data-mj-component-style', '');
      link.addEventListener?.('error', () => safeReport(onError, { key: row?.key, phase: 'component-styles', error: new Error('Falha ao carregar CSS') }), { once: true });
      links.set(url, link);
      documentRef.head.appendChild(link);
    }
  }
  function clear() { apply(null); }
  return Object.freeze({ apply, clear });
}

/*
 * Resolve a rota pública de componente a partir do path do site.
 * Devolve { element, route, params } quando um componente HABILITADO
 * declara o encaixe exato; senão null (o 404 canônico do núcleo segue).
 * Precedência NATIVA: o núcleo só chama aqui DEPOIS de nenhuma rota
 * nativa casar — um pacote nunca captura /article, /search etc.
 * A ordem declarada no manifesto é a ordem de casamento; rotas mais
 * específicas devem vir primeiro no manifesto (documentado no contrato).
 */
export function matchComponentRoute(extensions, path) {
  const match = COMPONENT_ROUTE_PREFIX.exec(path);
  if (!match) return null;
  const element = match[1];
  const remainder = match[2] ?? '';
  const segments = remainder.split('/').filter((segment) => segment !== '');
  for (const row of Array.isArray(extensions) ? extensions : []) {
    if (!row || row.type !== 'Component' || row.enabled === false) continue;
    const definitions = componentDefinitionsFromManifest(row);
    if (definitions.element !== element) continue;
    // Ordem A fase 2: componente com armazenamento declarado e NÃO pronto
    // navega para a mensagem honesta — o gate é resolvido no render do
    // index.js (matchComponentRoute devolve o match com o estado).
    if (definitions.storage.length && componentStorageState(row).status !== 'ready') {
      for (const route of definitions.routes) {
        const routeSegments = route.path.split('/');
        if (segments.length !== routeSegments.length) continue;
        const params = {};
        let matched = true;
        for (let index = 0; index < routeSegments.length; index += 1) {
          const declared = routeSegments[index];
          if (declared.startsWith(':')) {
            if (!segments[index]) { matched = false; break; }
            params[declared.slice(1)] = safeDecode(segments[index]);
          } else if (declared !== segments[index]) { matched = false; break; }
        }
        if (matched) return { row, route, params, componentPath: `/c/${element}/${route.path}`, awaitsConfiguration: true };
      }
      // Rota não declarada com storage pendente: sem match (404 honesto).
      continue;
    }
    for (const route of definitions.routes) {
      const routeSegments = route.path.split('/');
      if (segments.length !== routeSegments.length) continue;
      const params = {};
      let matched = true;
      for (let index = 0; index < routeSegments.length; index += 1) {
        const declared = routeSegments[index];
        if (declared.startsWith(':')) {
          if (!segments[index]) { matched = false; break; }
          params[declared.slice(1)] = safeDecode(segments[index]);
        } else if (declared !== segments[index]) { matched = false; break; }
      }
      if (matched) return { row, route, params, componentPath: `/c/${element}/${route.path}` };
    }
  }
  return null;
}

function safeDecode(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

/** Rotas de menu de um componente habilitado (path LITERAL declarado). */
export function componentMenuEntries(extensions) {
  const entries = [];
  for (const row of Array.isArray(extensions) ? extensions : []) {
    if (!row || row.type !== 'Component' || row.enabled === false) continue;
    const definitions = componentDefinitionsFromManifest(row);
    // Ordem A fase 2: storage declarado e não Pronto não publica itens de
    // menu (itens órfãos permanecem editáveis como custom, R-01 intacto).
    if (definitions.storage.length && componentStorageState(row).status !== 'ready') continue;
    for (const route of definitions.routes) {
      if (route.menu && !route.path.includes(':')) entries.push({ componentKey: row.key, element: definitions.element, path: route.path, view: route.view, title: row.title });
    }
  }
  return entries;
}
