/** api1 deliberately distinguishes native attachment from imperative opening. */
export function createPersonProfileHost({ provider }) {
  if (typeof provider?.attach !== 'function') throw new TypeError('Native provider required.');
  const active = new Set();
  const roots = new WeakSet();
  let disposed = false;
  const unavailable = () => Object.assign(new Error('Imperative native opening is not supported.'), { code: 'capability-unavailable' });
  const capabilities = Object.freeze({ attach: true, open: false, dispose: true, abort: true, expandedModal: false });
  return Object.freeze({
    apiVersion: 1,
    provider: 'spfx-live-persona-internal-v1',
    capabilities,
    async attach({ element, person, signal, onCardOpen, onCardClose } = {}) {
      if (disposed) throw Object.assign(new Error('Host disposed.'), { code: 'host-disposed' });
      if (!element || element.nodeType !== 1 || element.childNodes.length !== 0) throw new TypeError('An empty dedicated element is required.');
      if (roots.has(element)) throw new TypeError('Element already owned by this host.');
      if (typeof person?.upn !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(person.upn) || person.upn.length > 320) throw new TypeError('A user principal name is required.');
      if (typeof person.displayName !== 'string' || !person.displayName.trim()) throw new TypeError('Display name required.');
      if (signal?.aborted) throw Object.assign(new Error('Attachment aborted.'), { name: 'AbortError', code: 'aborted' });
      let closed = false;
      let nativeCleanup;
      let cancel;
      const cancellation = new Promise((_, reject) => { cancel = reject; });
      const cleanup = () => {
        if (closed) return;
        closed = true;
        active.delete(cleanup);
        roots.delete(element);
        signal?.removeEventListener('abort', abort);
        try { nativeCleanup?.(); } finally { cancel(Object.assign(new Error('Attachment aborted.'), { name: 'AbortError', code: 'aborted' })); }
      };
      const abort = () => cleanup();
      active.add(cleanup);
      roots.add(element);
      signal?.addEventListener('abort', abort, { once: true });
      // Provider loads may finish after disposal. Always release a late mount.
      const mounting = Promise.resolve().then(() => {
        if (closed) throw Object.assign(new Error('Attachment aborted.'), { name: 'AbortError' });
        return provider.attach({ element, person: { upn: person.upn, displayName: person.displayName },
          isCancelled: () => closed, onCardOpen: () => { if (!closed) onCardOpen?.(); }, onCardClose: () => { if (!closed) onCardClose?.(); } });
      }).then((release) => {
        if (typeof release !== 'function') throw new TypeError('Provider must return cleanup.');
        nativeCleanup = release;
        if (closed) release();
      });
      try { await Promise.race([mounting, cancellation]); }
      catch (error) { cleanup(); throw error; }
      return Object.freeze({ dispose: cleanup, abort: cleanup, open: async () => { throw unavailable(); } });
    },
    async open() { throw unavailable(); },
    abort() { for (const release of [...active]) release(); },
    dispose() { disposed = true; for (const release of [...active]) release(); }
  });
}
