import { createSharePointComponentStorageJournal } from './sharepoint-component-storage-journal.js';

const FIELDS = ['componentKey', 'resourceKey', 'listId', 'kind', 'title', 'serverRelativeUrl', 'origin', 'operationId'];
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
function proofData(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Recibo de criação inválido.');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some(key => !FIELDS.includes(key) || !Object.hasOwn(descriptors[key], 'value')) || FIELDS.some(key => typeof descriptors[key]?.value !== 'string')) throw new TypeError('Recibo de criação inválido.');
  const proof = Object.fromEntries(FIELDS.map(key => [key, descriptors[key].value]));
  if (!keyPattern.test(proof.componentKey) || !/^[a-z][a-z0-9-]{1,39}$/.test(proof.resourceKey)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(proof.listId)
    || !['list', 'library'].includes(proof.kind) || !proof.title || proof.title.length > 255
    || !proof.serverRelativeUrl.startsWith('/') || /[\\?#%\u0000-\u001f]/.test(proof.serverRelativeUrl) || proof.serverRelativeUrl.split('/').some(part => part === '..' || part === '.')
    || proof.origin !== 'created' || !keyPattern.test(proof.operationId)) throw new TypeError('Recibo de criação inválido.');
  return proof;
}

/** Durable original creation acknowledgements, independent of bindings/journal cleanup. */
export function createSharePointComponentOwnershipStore({ transport, mutationTransportFactory, webUrl, libraryPath } = {}) {
  if (!transport?.request || typeof mutationTransportFactory !== 'function') throw new TypeError('Transporte de ownership indisponível.');
  const validPath = value => typeof value === 'string' && value.startsWith('/') && !/[\\?#%:'"<>\u0000-\u0020]/.test(value) && !value.includes('//') && !value.split('/').some(part => part === '.' || part === '..');
  if (!validPath(webUrl) || webUrl !== '/' && webUrl.endsWith('/') || !validPath(libraryPath) || libraryPath.endsWith('/') || !libraryPath.startsWith(`${webUrl === '/' ? '' : webUrl}/SiteAssets/`)) throw new TypeError('Contexto de ownership inválido.');
  const original = `${libraryPath}/component-storage`, target = `${libraryPath}/component-ownership`;
  const quote = value => encodeURIComponent(value.replaceAll("'", "''"));
  const journals = new Map(), busy = new Set();
  function journalFor(key) {
    if (!keyPattern.test(key ?? '')) throw new TypeError('Chave de componente inválida.');
    if (!journals.has(key)) {
      const adapt = client => ({ async request(url, options) {
        // Exact lexical mapping only; neither bodies nor arbitrary scopes are rewritten.
        const mapped = url.replace(quote(`${original}/${key}.json`), quote(`${target}/${key}.json`)).replace(quote(original), quote(target));
        const response = await client.request(mapped, options);
        const record = response?.data?.d ?? response?.data;
        if (record?.ServerRelativeUrl !== `${target}/${key}.json`) return response;
        const data = { ...record, ServerRelativeUrl: `${original}/${key}.json` };
        return { ...response, data: response.data?.d ? { ...response.data, d: data } : data };
      } });
      journals.set(key, createSharePointComponentStorageJournal({ transport: adapt(transport), mutationTransportFactory: guard => adapt(mutationTransportFactory(guard)), webUrl, libraryPath, key }));
    }
    return journals.get(key);
  }
  async function read(key, options) {
    const value = await journalFor(key).read(options);
    if (value === null) return { receipts: [] };
    if (!value || value.version !== 1 || !Array.isArray(value.receipts) || value.receipts.length > 1000) throw new TypeError('Ownership inválido.');
    const receipts = value.receipts.map(proofData);
    if (receipts.some(proof => proof.componentKey !== key) || new Set(receipts.map(proof => proof.listId)).size !== receipts.length) throw new TypeError('Ownership inválido.');
    return { receipts };
  }
  async function mutate(key, options, operation) {
    const journal = journalFor(key);
    if (busy.has(key)) throw Object.assign(new Error('Ownership ocupado.'), { code: 'concurrency-conflict' });
    busy.add(key);
    try { return await operation(journal, await read(key, options)); } finally { busy.delete(key); }
  }
  return Object.freeze({
    read,
    async record(value, options = {}) {
      const proof = proofData(value);
      return mutate(proof.componentKey, options, async (journal, state) => {
        const prior = state.receipts.find(entry => entry.listId === proof.listId);
        if (prior) {
          if (FIELDS.some(key => prior[key] !== proof[key])) throw Object.assign(new Error('Recibo de criação conflitante.'), { code: 'concurrency-conflict' });
          return prior;
        }
        await journal.write({ version: 1, receipts: [...state.receipts, proof] }, options);
        return proof;
      });
    },
    async remove(key, options = {}) {
      const { expectedReceipts, ...journalOptions } = options;
      const expected = expectedReceipts === undefined ? undefined : expectedReceipts.map(proofData);
      return mutate(key, journalOptions, async (journal, state) => {
        if (expected && (expected.length !== state.receipts.length || state.receipts.some(proof => !expected.some(entry => FIELDS.every(field => entry[field] === proof[field]))))) {
          throw Object.assign(new Error('Ownership alterado após a inspeção.'), { code: 'concurrency-conflict' });
        }
        await journal.write(null, journalOptions);
      });
    }
  });
}
