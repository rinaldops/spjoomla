import { createSpfxPersonProfileHost } from './live-persona-provider.js';

/** Same-host injection seam, callable by a private MSE fork or this wrapper. */
export async function mountWithPersonProfile({ serviceScope, allowInternalLivePersona, mountSPJoomlaSite, root, options = {} }) {
  if (typeof mountSPJoomlaSite !== 'function') throw new TypeError('Explicit SPJoomla mount function required.');
  const personProfileHost = createSpfxPersonProfileHost({ serviceScope, allowInternalLivePersona });
  let composition;
  try {
    composition = await mountSPJoomlaSite({ ...options, root, personProfileHost });
    // The current shared core does not yet propagate this port. The handshake
    // makes that gap observable rather than declaring integration successful.
    const integrated = composition?.application?.personProfileHost === personProfileHost;
    return Object.freeze({ composition, personProfileHost, integrated,
      dispose() { try { composition.application.stop(); } finally { personProfileHost.dispose(); } }
    });
  } catch (error) { personProfileHost.dispose(); throw error; }
}
