import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { SPComponentLoader } from '@microsoft/sp-loader';
import { createPersonProfileHost } from './person-profile-host.js';

export const INTERNAL_CONTRACT = Object.freeze({
  version: 1,
  componentId: '437c7dc1-e310-441e-8282-1142ed448cf0',
  exportName: 'LivePersonaCard',
  targetSpfxDependency: '1.21.1',
  supportedOperations: Object.freeze(['attach'])
});

/** Call ONLY from an actual SPFx webpart, using this.context.serviceScope. */
export function createSpfxPersonProfileHost({ serviceScope, allowInternalLivePersona = false }) {
  if (allowInternalLivePersona !== true) throw Object.assign(new Error('Internal LivePersona requires explicit opt-in.'), { code: 'internal-provider-disabled' });
  if (typeof serviceScope?.whenFinished !== 'function' || typeof serviceScope?.consume !== 'function') throw new TypeError('Authentic SPFx serviceScope required.');
  let library;
  const load = () => {
    if (!library) library = new Promise((resolve) => serviceScope.whenFinished(resolve))
      .then(() => SPComponentLoader.loadComponentById(INTERNAL_CONTRACT.componentId))
      .then((exports) => {
        const Card = exports?.[INTERNAL_CONTRACT.exportName];
        if (typeof Card !== 'function') throw Object.assign(new Error('Native card export unavailable.'), { code: 'native-contract-unavailable' });
        return Card;
      }).catch((error) => { library = undefined; throw error; });
    return library;
  };
  return createPersonProfileHost({ provider: {
    async attach({ element, person, isCancelled, onCardOpen, onCardClose }) {
      const Card = await load();
      if (isCancelled()) return () => {};
      // Native component owns click/hover and the card UI. No synthetic click,
      // presence, Files, OneDrive profile URL, or imperative expansion.
      try {
        ReactDOM.render(React.createElement(Card, {
          serviceScope, upn: person.upn, onCardOpen,
          onCardClose: () => {
            onCardClose();
            // Restore only an unclaimed focus to our own trigger. Never probe
            // native component internals or steal focus from another control.
            const document = element.ownerDocument;
            if (!isCancelled() && element.isConnected !== false && document?.activeElement === document.body) element.querySelector('button')?.focus({ preventScroll: true });
          }
        }, React.createElement('button', { type: 'button', title: `Perfil de ${person.displayName}`,
          'aria-label': `Perfil de ${person.displayName}`, style: { whiteSpace: 'nowrap', minWidth: 44, minHeight: 44 } }, 'Ver perfil')), element);
      } catch (error) { ReactDOM.unmountComponentAtNode(element); throw error; }
      return () => { ReactDOM.unmountComponentAtNode(element); };
    }
  } });
}
