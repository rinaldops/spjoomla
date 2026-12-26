import { createSharePointExtensionMigrationJournal } from './sharepoint-extension-migration-journal.js';

export function createMemoryInstallationStorage() {
  const records = new Map();
  return Object.freeze({ getItem: key => records.get(key) ?? null, setItem(key, value) { records.set(key, value); }, removeItem(key) { records.delete(key); } });
}

export function createSharePointRootReplacementJournal({ transport, webUrl, libraryPath, mutationTransportFactory } = {}) {
  const journal = createSharePointExtensionMigrationJournal({ transport, webUrl, libraryPath, key: 'root-replacement', mutationTransportFactory });
  let current;
  return Object.freeze({
    setCurrent(value) { current = value; },
    async read() { return journal.read({ isCurrent: current }); },
    async write(value) { return journal.write(value, { isCurrent: current }); },
    async clear(expected) { const value = await this.read(); if (JSON.stringify(value) !== JSON.stringify(expected)) throw new Error('Diário mudou durante reconciliação.'); await this.write(null); }
  });
}

export function createRootReplacementJournal({ storage, webUrl } = {}) {
  if (typeof webUrl !== 'string' || !webUrl.startsWith('/') || webUrl.startsWith('//')) throw new TypeError('Site inválido no diário de raízes.');
  return createInstallationJournal({ storage, key: `spjoomla:installation:roots:${webUrl}` });
}

/** Private same-browser journal; no cross-user/browser transaction or tenant writes. */
export function createInstallationJournal({ storage, key } = {}) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof key !== 'string' || !key.startsWith('spjoomla:installation:')) throw new TypeError('Diário privado de instalação indisponível.');
  return Object.freeze({
    read() {
      const raw = storage.getItem(key);
      if (raw === null) return null;
      if (typeof raw !== 'string' || raw.length > 256 * 1024) throw new TypeError('Diário inválido.');
      return JSON.parse(raw);
    },
    clear(expected) {
      const raw = storage.getItem(key);
      if (raw === null || JSON.stringify(JSON.parse(raw)) !== JSON.stringify(expected)) throw new TypeError('Diário mudou; reinício cancelado.');
      if (typeof storage.removeItem !== 'function') throw new TypeError('Diário não pode ser limpo.');
      storage.removeItem(key);
      if (storage.getItem(key) !== null) throw new TypeError('Limpeza do diário não confirmada.');
    },
    write(value) {
      const raw = JSON.stringify(value);
      if (typeof raw !== 'string' || raw.length > 256 * 1024) throw new TypeError('Diário excede limite.');
      storage.setItem(key, raw);
      if (storage.getItem(key) !== raw) throw new TypeError('Diário não confirmado.');
    }
  });
}
