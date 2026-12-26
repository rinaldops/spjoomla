/*
 * Instalação por manifesto declarativo (equivalente funcional restrito ao
 * com_installer). O painel nunca baixa nem executa código: valida um
 * manifesto JSON (objeto ou texto) cujo `entryPointUrl` aponta para um
 * módulo ES já publicado (caminho relativo ou HTTPS), e só então grava o
 * registro. Nenhum `eval`/`Function`/import dinâmico acontece aqui.
 *
 * Manifesto aceito:
 *   { type: 'Module'|'Plugin'|'Template', key, title, version,
 *     entryPointUrl, description?, author?, group? (Plugin),
 *     params?: [definições], positions?: [...] (Template), styles? (Template),
 *     layouts?: [{ target, name, label }] (Template — catálogo declarativo
 *     de layouts, PLANO-R-01 §2.1; nunca executamos o entrypoint para
 *     descobri-lo) }
 */
import { ValidationError, ownDataValue } from '../core/contracts.js';
import { extensionKey, sameSiteModuleUrl, templatePositions, templateStyles, BUILTIN_MODULE_KEYS as BUILTIN_KEYS, NATIVE_COMPONENT_KEYS, COMPONENT_ELEMENT_PATTERN } from './extension-input.js';
import { normalizeParamDefinitions } from './declared-params.js';
import { isLegacyModuleKey } from './module-keys.js';
import { BUILTIN_TEMPLATES } from './template-styles.js';
import { layoutCatalogEntries } from './template-metadata.js';

export const PLUGIN_GROUPS = Object.freeze(['content', 'system', 'search', 'editors', 'user', 'extension']);
const MAX_MANIFEST = 64 * 1024;
const SERVICE_ID = /^[a-z][a-z0-9._-]{1,99}$/;
const ROUTE_SEGMENT = /^[a-z0-9-]{1,40}$/;
const ROUTE_PARAM = /^:[a-z][a-z0-9_]{0,39}$/;
const VIEW_NAME = /^[a-z][a-z0-9_-]{0,39}$/;
const ADMIN_PAGE_ID = /^[a-z][a-z0-9_-]{0,39}$/;

/*
 * Component externo (docs/CONTRATO-COMPONENTES-EXTERNOS.md §§2/3/4/5):
 * validação PURAMENTE de dados — rotas/serviços/admin/páginas declarados
 * aqui nunca executam o entrypoint. path é o IDENTIFICADOR de rota
 * (persistido literalmente no ManifestJson e nos itens de menu; nunca
 * confundir com o nome da view, que pode ser distinto).
 */
export function componentRoutes(value) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value) || value.length > 10) throw new ValidationError('Manifesto: routes deve ser uma lista de até 10 rotas.');
  const routes = [];
  const seenPaths = new Set();
  const seenViews = new Set();
  for (const route of value) {
    if (!route || typeof route !== 'object' || Array.isArray(route)) throw new ValidationError('Manifesto: rota deve ser um objeto.');
    const path = typeof route.path === 'string' ? route.path.trim() : '';
    const view = typeof route.view === 'string' ? route.view.trim() : '';
    const menu = route.menu === true || route.menu === 'true';
    if (!path || !view) throw new ValidationError('Manifesto: rota requer path e view.');
    const segments = path.split('/');
    if (!segments.length || segments.length > 8 || segments.some((segment) => !ROUTE_SEGMENT.test(segment) && !ROUTE_PARAM.test(segment))) {
      throw new ValidationError('Manifesto: path de rota inválido (1–8 segmentos [a-z0-9-] ou :param).');
    }
    if (!VIEW_NAME.test(view)) throw new ValidationError('Manifesto: view de rota inválida.');
    if (menu && segments.some((segment) => ROUTE_PARAM.test(segment))) throw new ValidationError('Manifesto: rota com :param não pode ser item de menu.');
    if (seenPaths.has(path)) throw new ValidationError('Manifesto: path de rota duplicado.');
    if (seenViews.has(view)) throw new ValidationError('Manifesto: view de rota duplicada.');
    seenPaths.add(path);
    seenViews.add(view);
    routes.push(Object.freeze({ path, view, menu, segments: Object.freeze(segments.map((segment) => segment.slice(0, 1) === ':' ? { param: segment.slice(1) } : { literal: segment })) }));
  }
  return Object.freeze(routes);
}

function serviceApiVersion(value, field) {
  const api = Number(value);
  if (!Number.isSafeInteger(api) || api < 1 || api > 99) throw new ValidationError(`Manifesto: ${field} deve ser inteiro 1–99.`);
  return api;
}

export function componentServices(value, { field = 'services' } = {}) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value) || value.length > 10) throw new ValidationError(`Manifesto: ${field} deve ser uma lista de até 10 serviços.`);
  const seen = new Set();
  const services = [];
  for (const service of value) {
    if (!service || typeof service !== 'object' || Array.isArray(service)) throw new ValidationError(`Manifesto: ${field} deve conter objetos de serviço.`);
    const id = typeof service.id === 'string' ? service.id.trim() : '';
    if (!SERVICE_ID.test(id)) throw new ValidationError(`Manifesto: ${field} id inválido.`);
    if (seen.has(id)) throw new ValidationError(`Manifesto: ${field} id duplicado.`);
    seen.add(id);
    services.push(Object.freeze({ id, api: serviceApiVersion(service.api, `${field} api`) }));
  }
  return Object.freeze(services);
}

export function componentRequires(value, provided) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value) || value.length > 10) throw new ValidationError('Manifesto: requires deve ser uma lista de até 10 dependências.');
  const providedIds = new Set((provided ?? []).map((service) => service.id));
  const seen = new Set();
  const requires = [];
  for (const require of value) {
    if (!require || typeof require !== 'object' || Array.isArray(require)) throw new ValidationError('Manifesto: requires deve conter objetos de dependência.');
    const serviceId = typeof require.service === 'string' ? require.service.trim() : '';
    if (!SERVICE_ID.test(serviceId)) throw new ValidationError('Manifesto: requires service inválido.');
    // Auto-requerimento é erro: usar o próprio serviço é interno ao pacote,
    // nunca uma dependência externa (revisão estratégica item 1).
    if (providedIds.has(serviceId)) throw new ValidationError('Manifesto: requires não pode apontar serviço fornecido pelo próprio pacote.');
    if (seen.has(serviceId)) throw new ValidationError('Manifesto: requires service duplicado.');
    seen.add(serviceId);
    requires.push(Object.freeze({ service: serviceId, api: serviceApiVersion(require.api, 'requires api'), required: require.required === true || require.required === 'true' }));
  }
  return Object.freeze(requires);
}

export function componentAdminPages(value) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value) || value.length > 10) throw new ValidationError('Manifesto: adminPages deve ser uma lista de até 10 páginas.');
  const seen = new Set();
  const pages = [];
  for (const page of value) {
    if (!page || typeof page !== 'object' || Array.isArray(page)) throw new ValidationError('Manifesto: adminPages deve conter objetos de página.');
    const id = typeof page.id === 'string' ? page.id.trim() : '';
    const title = typeof page.title === 'string' ? page.title.trim() : '';
    if (!ADMIN_PAGE_ID.test(id)) throw new ValidationError('Manifesto: adminPages id inválido.');
    if (!title || title.length > 100) throw new ValidationError('Manifesto: adminPages title inválido.');
    if (seen.has(id)) throw new ValidationError('Manifesto: adminPages id duplicado.');
    seen.add(id);
    pages.push(Object.freeze({ id, title }));
  }
  return Object.freeze(pages);
}

/*
 * Armazenamento declarativo do componente (mj:storage):: recursos
 * `list`/`library` com key estável, suffix (nome final = prefixo +
 * suffix na criação, ASCII CamelCase), rótulo e schema de campos no
 * MESMO formato de infrastructure/spmiddle-schemas.js (internalName,
 * displayName, type, required, choices, defaultValue, indexed,
 * unique, indexes). Dados puros — nada executável; o painel/site leem
 * do envelope sem importar o entrypoint.
 *
 * ASCII estrito: key, suffix, internalName e (no assistente) o prefixo.
 * CHOICES aceitam Unicode/acentos — são valores de dados, não nomes de
 * recursos; no vínculo, as choices declaradas devem estar contidas nas
 * existentes (comparação exata, esclarecimento frente B, 16/12/2026).
 */
const RESOURCE_KEY = /^[a-z][a-z0-9-]{1,39}$/;
const RESOURCE_SUFFIX = /^[A-Z][A-Za-z0-9]{1,59}$/;
const RESOURCE_TITLE_LIMIT = 100;
const RESOURCE_FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;
const STORAGE_KINDS = new Set(['list', 'library']);
const STORAGE_FIELD_TYPES = new Set(['Text', 'MultilineText', 'Number', 'DateTime', 'Boolean', 'Choice']);
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const MAX_STORAGE_RESOURCES = 8;

function storageField(field, { index }) {
  if (!field || typeof field !== 'object' || Array.isArray(field)) throw new ValidationError('Manifesto: campo de armazenamento deve ser um objeto.');
  const internalName = typeof field.internalName === 'string' ? field.internalName.trim() : '';
  if (!FIELD_NAME.test(internalName)) throw new ValidationError(`Manifesto: campo de armazenamento ${index} exige internalName ASCII (letra seguida de letras/dígitos).`);
  const type = typeof field.type === 'string' ? field.type.trim() : '';
  if (!STORAGE_FIELD_TYPES.has(type)) throw new ValidationError(`Manifesto: tipo de campo inválido (${internalName}); use Text, MultilineText, Number, DateTime, Boolean ou Choice.`);
  const result = { internalName, displayName: typeof field.displayName === 'string' && field.displayName.trim() ? field.displayName.trim() : internalName, type };
  if (field.required !== undefined) {
    if (typeof field.required !== 'boolean') throw new ValidationError(`Manifesto: required do campo ${internalName} deve ser boolean.`);
    result.required = field.required;
  }
  if (type === 'Choice') {
    if (!Array.isArray(field.choices) || field.choices.length < 1 || field.choices.length > 60) throw new ValidationError(`Manifesto: campo Choice ${internalName} exige 1–60 choices.`);
    const seen = new Set();
    for (const choice of field.choices) {
      if (typeof choice !== 'string' || !choice.trim() || choice.length > 255 || choice !== choice.trim() || seen.has(choice)) throw new ValidationError(`Manifesto: choices do campo ${internalName} devem ser strings únicas de até 255 caracteres.`);
      seen.add(choice);
    }
    result.choices = Object.freeze([...field.choices]);
    if (field.defaultValue !== undefined) {
      if (typeof field.defaultValue !== 'string' || !result.choices.includes(field.defaultValue)) throw new ValidationError(`Manifesto: defaultValue do campo Choice ${internalName} deve ser uma das choices declaradas.`);
      result.defaultValue = field.defaultValue;
    }
  } else if (field.defaultValue !== undefined) {
    if (type === 'Boolean') {
      if (typeof field.defaultValue !== 'boolean') throw new ValidationError(`Manifesto: defaultValue do campo Boolean ${internalName} deve ser boolean.`);
      result.defaultValue = field.defaultValue;
    } else if (type === 'Number') {
      if (typeof field.defaultValue !== 'number' || !Number.isFinite(field.defaultValue)) throw new ValidationError(`Manifesto: defaultValue do campo Number ${internalName} deve ser número finito.`);
      result.defaultValue = field.defaultValue;
    } else {
      if (typeof field.defaultValue !== 'string' || field.defaultValue.length > 255) throw new ValidationError(`Manifesto: defaultValue do campo ${internalName} deve ser string de até 255 caracteres.`);
      result.defaultValue = field.defaultValue;
    }
  }
  if (field.indexed !== undefined) {
    if (typeof field.indexed !== 'boolean') throw new ValidationError(`Manifesto: indexed do campo ${internalName} deve ser boolean.`);
    result.indexed = field.indexed;
  }
  if (field.unique !== undefined) {
    if (typeof field.unique !== 'boolean') throw new ValidationError(`Manifesto: unique do campo ${internalName} deve ser boolean.`);
    if (field.unique && result.indexed !== true) throw new ValidationError(`Manifesto: unique exige indexed no campo ${internalName}.`);
    result.unique = field.unique;
  }
  return Object.freeze(result);
}

function storageResource(resource, { index }) {
  if (!resource || typeof resource !== 'object' || Array.isArray(resource)) throw new ValidationError('Manifesto: recurso de armazenamento deve ser um objeto.');
  const kind = typeof resource.kind === 'string' ? resource.kind.trim() : '';
  if (!STORAGE_KINDS.has(kind)) throw new ValidationError(`Manifesto: recurso de armazenamento ${index} exige kind list ou library.`);
  const key = typeof resource.key === 'string' ? resource.key.trim() : '';
  if (!RESOURCE_KEY.test(key)) throw new ValidationError(`Manifesto: key de recurso inválida (${key || 'ausente'}); use ^[a-z][a-z0-9-]{1,39}$.`);
  const suffix = typeof resource.suffix === 'string' ? resource.suffix.trim() : '';
  if (!RESOURCE_SUFFIX.test(suffix)) throw new ValidationError(`Manifesto: suffix de recurso inválido (${suffix || 'ausente'}); CamelCase ASCII ^[A-Z][A-Za-z0-9]{1,59}$.`);
  const title = typeof resource.title === 'string' && resource.title.trim() ? resource.title.trim() : suffix;
  if (title.length > RESOURCE_TITLE_LIMIT) throw new ValidationError(`Manifesto: título de recurso excede ${RESOURCE_TITLE_LIMIT} caracteres.`);
  const result = { kind, key, suffix, title };
  if (kind === 'library') {
    if (resource.folder !== undefined && resource.folder !== null && resource.folder !== '') {
      const folder = typeof resource.folder === 'string' ? resource.folder.trim() : '';
      if (!RESOURCE_FOLDER.test(folder)) throw new ValidationError(`Manifesto: folder de biblioteca inválido (${key}).`);
      result.folder = folder;
    }
  } else if (resource.folder !== undefined && resource.folder !== null && resource.folder !== '') {
    throw new ValidationError(`Manifesto: folder só se aplica a recursos library (${key}).`);
  }
  const fields = resource.fields === undefined || resource.fields === null ? [] : resource.fields;
  if (!Array.isArray(fields) || fields.length > 60) throw new ValidationError(`Manifesto: recurso ${key} aceita até 60 campos.`);
  const names = new Set();
  result.fields = Object.freeze(fields.map((field, fieldIndex) => {
    const normalized = storageField(field, { index: `${index}.${fieldIndex + 1}` });
    if (names.has(normalized.internalName)) throw new ValidationError(`Manifesto: campo duplicado no recurso ${key} (${normalized.internalName}).`);
    names.add(normalized.internalName);
    return normalized;
  }));
  const indexes = resource.indexes === undefined || resource.indexes === null ? [] : resource.indexes;
  if (!Array.isArray(indexes) || indexes.length > 10) throw new ValidationError(`Manifesto: recurso ${key} aceita até 10 índices.`);
  result.indexes = Object.freeze(indexes.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new ValidationError(`Manifesto: índice do recurso ${key} deve ser um objeto { fields, unique }.`);
    const fields = entry.fields;
    if (!Array.isArray(fields) || fields.length < 1 || fields.length > 2) throw new ValidationError(`Manifesto: índice do recurso ${key} exige 1–2 campos.`);
    for (const name of fields) {
      if (typeof name !== 'string' || !names.has(name)) throw new ValidationError(`Manifesto: índice do recurso ${key} aponta campo não declarado (${String(name)}).`);
    }
    if (new Set(fields).size !== fields.length) throw new ValidationError(`Manifesto: índice do recurso ${key} repete campo.`);
    const unique = entry.unique === true;
    if (unique && fields.length === 1) {
      const field = result.fields.find((candidate) => candidate.internalName === fields[0]);
      if (field.indexed !== true) throw new ValidationError(`Manifesto: índice único do recurso ${key} exige indexed no campo ${fields[0]}.`);
    }
    return Object.freeze({ fields: Object.freeze([...fields]), unique });
  }));
  return Object.freeze(result);
}

export function componentStorage(value) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value) || value.length > MAX_STORAGE_RESOURCES) throw new ValidationError(`Manifesto: storage deve ser uma lista de até ${MAX_STORAGE_RESOURCES} recursos.`);
  const seenKeys = new Set();
  const seenSuffixes = new Set();
  const resources = [];
  value.forEach((resource, index) => {
    const normalized = storageResource(resource, { index: index + 1 });
    if (seenKeys.has(normalized.key)) throw new ValidationError(`Manifesto: key de recurso duplicada (${normalized.key}).`);
    if (seenSuffixes.has(normalized.suffix)) throw new ValidationError(`Manifesto: suffix de recurso duplicado (${normalized.suffix}).`);
    seenKeys.add(normalized.key);
    seenSuffixes.add(normalized.suffix);
    resources.push(normalized);
  });
  return Object.freeze(resources);
}

/*
 * Uso declarado de recursos de componente por um MODULO consumidor
 * (mj:uses): { element com_…, resource key, service?, api? }. Só
 * funciona com o componente Pronto; o runtime entrega os mesmos
 * vínculos. Limite 5 entradas (recursos distintos).
 */
export function componentUses(value) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value) || value.length > 5) throw new ValidationError('Manifesto: uses deve ser uma lista de até 5 recursos declarados.');
  const seen = new Set();
  const uses = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new ValidationError('Manifesto: uses deve conter objetos { element, resource }.');
    const element = typeof entry.element === 'string' ? entry.element.trim() : '';
    if (!COMPONENT_ELEMENT_PATTERN.test(element)) throw new ValidationError('Manifesto: uses.element deve ser um componente com_<nome>.');
    const resource = typeof entry.resource === 'string' ? entry.resource.trim() : '';
    if (!RESOURCE_KEY.test(resource)) throw new ValidationError(`Manifesto: uses.resource inválida (${resource || 'ausente'}).`);
    const token = `${element}\n${resource}`;
    if (seen.has(token)) throw new ValidationError(`Manifesto: uses duplicado (${element}/${resource}).`);
    seen.add(token);
    const result = { element, resource };
    if (entry.service !== undefined) {
      if (typeof entry.service !== 'string' || !SERVICE_ID.test(entry.service.trim())) throw new ValidationError('Manifesto: uses.service inválida.');
      result.service = entry.service.trim();
      result.api = serviceApiVersion(entry.api, 'uses api');
    }
    uses.push(Object.freeze(result));
  }
  return Object.freeze(uses);
}

function componentElement(value) {
  const element = typeof value === 'string' ? value.trim() : '';
  if (!COMPONENT_ELEMENT_PATTERN.test(element)) throw new ValidationError('Manifesto: element de componente deve ser com_<nome> minúsculo (3–40).');
  return element;
}

function componentStyles(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 50) throw new ValidationError('Manifesto: styles deve ser uma lista com no máximo 50 arquivos CSS.');
  const styles = value.map((style) => {
    if (typeof style !== 'string' || !style.startsWith('/') || style.startsWith('//') || /[\\?#\u0000-\u0020\u007f]/.test(style)) {
      throw new ValidationError('Manifesto: URL de estilo de componente inválida.');
    }
    if (!style.toLowerCase().endsWith('.css') || style.split('/').some((part) => part === '.' || part === '..')) throw new ValidationError('Manifesto: estilos de componente devem ser caminhos seguros para arquivos CSS.');
    return style;
  });
  if (new Set(styles).size !== styles.length) throw new ValidationError('Manifesto: estilo de componente duplicado.');
  return styles;
}

function text(value, field, max = 200, required = true) {
  const result = value === undefined || value === null ? '' : String(value).trim();
  if (required && !result) throw new ValidationError(`Manifesto: ${field} é obrigatório.`);
  if (result.length > max) throw new ValidationError(`Manifesto: ${field} excede ${max} caracteres.`);
  return result;
}


export function parseExtensionManifest(input) {
  let manifest = input;
  if (typeof manifest === 'string') {
    if (manifest.length > MAX_MANIFEST) throw new ValidationError('Manifesto excede 64 KB.');
    try { manifest = JSON.parse(manifest); } catch { throw new ValidationError('Manifesto deve ser JSON válido.'); }
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new ValidationError('Manifesto deve ser um objeto JSON.');
  const type = text(manifest.type, 'type');
  if (!['Module', 'Plugin', 'Template', 'Component'].includes(type)) throw new ValidationError('Manifesto: type deve ser Module, Plugin, Template ou Component.');
  const key = extensionKey(manifest.key);
  // F1a: a chave antiga também colide — continua reservada para o nativo
  // correspondente (um módulo de terceiro não pode fingir ser `search`).
  if (type === 'Module' && BUILTIN_KEYS.includes(key)) throw new ValidationError('Manifesto: key colide com um módulo nativo.');
  if (type === 'Module' && isLegacyModuleKey(key)) throw new ValidationError('Manifesto: key colide com um módulo nativo.');
  if (type === 'Template' && BUILTIN_TEMPLATES.includes(key)) throw new ValidationError('Manifesto: key colide com um template integrado.');
  if (type === 'Component' && NATIVE_COMPONENT_KEYS.includes(key)) throw new ValidationError('Manifesto: key colide com um componente nativo.');
  const result = {
    type, key,
    title: text(manifest.title, 'title'),
    version: text(manifest.version, 'version', 40),
    entryPointUrl: sameSiteModuleUrl(manifest.entryPointUrl),
    description: text(manifest.description, 'description', 1000, false),
    author: text(manifest.author, 'author', 200, false),
    params: type === 'Template' ? [] : normalizeParamDefinitions(manifest.params)
  };
  if (type === 'Plugin') {
    const group = text(manifest.group ?? 'content', 'group', 40);
    if (!PLUGIN_GROUPS.includes(group)) throw new ValidationError(`Manifesto: group deve ser um de ${PLUGIN_GROUPS.join(', ')}.`);
    result.group = group;
  }
  if (type === 'Component') {
    result.element = componentElement(manifest.element);
    result.routes = componentRoutes(manifest.routes);
    result.services = componentServices(manifest.services);
    result.requires = componentRequires(manifest.requires, result.services);
    result.adminPages = componentAdminPages(manifest.adminPages);
    result.storage = componentStorage(manifest.storage);
    result.styles = componentStyles(manifest.styles ?? manifest.spJoomla?.styles);
  }
  if (type === 'Module') {
    // Módulo consumidor declara os recursos de componente que usa (frente B:
    // só funciona com o componente Pronto; runtime entrega os mesmos vínculos).
    result.uses = componentUses(manifest.uses ?? manifest.usesComponentResources);
  }
  if (type === 'Template') {
    const declarations = ownDataValue(manifest, 'paramDefinitions');
    // Older templates may use params for values rather than declarations. Only
    // an absent canonical field and an array-shaped alias declare parameters.
    const alias = Object.hasOwn(manifest, 'paramDefinitions') ? undefined : ownDataValue(manifest, 'params');
    const definitions = Object.hasOwn(manifest, 'paramDefinitions') ? declarations : Array.isArray(alias) ? alias : undefined;
    if (definitions !== undefined && !Array.isArray(definitions)) throw new ValidationError('Manifesto: paramDefinitions deve ser uma lista.');
    result.paramDefinitions = normalizeParamDefinitions(definitions);
    result.positionsJson = templatePositions(manifest.positions);
    result.styles = templateStyles(manifest.styles);
    // Catálogo declarativo de layouts (PLANO-R-01 §2.1): dados puros
    // `{ target, name, label }`, validados sem executar o entrypoint.
    // Pacote legado sem `layouts` é o caso normal: [].
    result.layoutCatalog = Object.hasOwn(manifest, 'layouts') ? layoutCatalogEntries(ownDataValue(manifest, 'layouts')) : [];
  }
  return Object.freeze(result);
}

/* JSON persistido em Extensions.ManifestJson (sem campos de identidade duplicados). */
export function manifestRecordJson(manifest) {
  const record = { version: manifest.version, description: manifest.description, author: manifest.author, group: manifest.group, params: manifest.params };
  // Component (CONTRATO-COMPONENTES-EXTERNOS §2.1): rotas/serviços/dependências/
  // páginas admin são DADOS puros persistidos no envelope — o painel e o site
  // leem sem importar o entrypoint. O path declarado é preservado literalmente.
  if (manifest.type === 'Component') {
    record.element = manifest.element;
    record.routes = manifest.routes.map((route) => ({ path: route.path, view: route.view, menu: route.menu }));
    record.services = manifest.services.map((service) => ({ id: service.id, api: service.api }));
    record.requires = manifest.requires.map((require) => ({ service: require.service, api: require.api, required: require.required }));
    record.adminPages = manifest.adminPages.map((page) => ({ id: page.id, title: page.title }));
    record.storage = manifest.storage.map((resource) => ({
      kind: resource.kind, key: resource.key, suffix: resource.suffix, title: resource.title,
      ...(resource.folder !== undefined ? { folder: resource.folder } : {}),
      fields: resource.fields.map((field) => {
        const stored = { internalName: field.internalName, displayName: field.displayName, type: field.type };
        if (field.required !== undefined) stored.required = field.required;
        if (field.choices !== undefined) stored.choices = [...field.choices];
        if (field.defaultValue !== undefined) stored.defaultValue = field.defaultValue;
        if (field.indexed !== undefined) stored.indexed = field.indexed;
        if (field.unique !== undefined) stored.unique = field.unique;
        return stored;
      }),
      indexes: resource.indexes.map((entry) => ({ fields: [...entry.fields], unique: entry.unique }))
    }));
    record.styles = [...manifest.styles];
  }
  if (manifest.type === 'Module' && manifest.uses?.length) {
    record.uses = manifest.uses.map((use) => ({ element: use.element, resource: use.resource, ...(use.service !== undefined ? { service: use.service, api: use.api } : {}) }));
  }
  return JSON.stringify(record);
}
