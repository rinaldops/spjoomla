import { BaseClientSideWebPart } from '@microsoft/sp-webpart-base';
import { createSpfxPersonProfileHost } from './live-persona-provider.js';
import { mountWithPersonProfile } from './mount-with-person-profile.js';
import { PropertyPaneToggle, PropertyPaneTextField } from '@microsoft/sp-property-pane';

/** Private wrapper preserves the SharePoint canvas and mounts one complete site. */
export default class PersonProfileHostWebPart extends BaseClientSideWebPart {
  async onInit() {
    await super.onInit();
    this._epoch = 0;
  }

  render() {
    const epoch = ++this._epoch;
    this._mounted?.dispose();
    this._host?.dispose();
    this._runtimeCleanup?.();
    this._preparation?.abort();
    this._preparation = new AbortController();
    this._runtimeCleanup = undefined;
    this._mounted = undefined;
    this._host = undefined;
    this.domElement.replaceChildren();
    const root = this.domElement.ownerDocument.createElement('div');
    root.setAttribute('data-spjoomla-site', '');
    this.domElement.append(root);
    this._renderNative(root, epoch).catch(() => {
      if (epoch === this._epoch) { root.textContent = 'Host nativo indisponível; confira opt-in e contrato SPFx.'; root.setAttribute('role', 'alert'); }
    });
  }

  async _renderNative(root, epoch) {
    if (this.properties.runtimeEntry) {
      const url = new URL(this.properties.runtimeEntry, this.context.pageContext.web.absoluteUrl);
      if (url.origin !== location.origin || url.protocol !== 'https:' || url.search || url.hash || url.username || url.password) throw new TypeError('Use an unsigned same-origin immutable runtime URL.');
      // runtimeEntry is administrator-controlled code, never a list field.
      const runtime = await import(/* webpackIgnore: true */ url.href);
      if (epoch !== this._epoch) return;
      if (typeof runtime.prepareHost !== 'function') throw new TypeError('Runtime must prepare its own scoped styles and layout.');
      const prepared = await runtime.prepareHost({ root, context: this.context, signal: this._preparation?.signal });
      if (typeof prepared?.dispose !== 'function' || !prepared.options) throw new TypeError('Invalid prepared runtime contract.');
      if (epoch !== this._epoch) { prepared.dispose(); return; }
      this._runtimeCleanup = prepared.dispose;
      const mounted = await mountWithPersonProfile({
        serviceScope: this.context.serviceScope,
        allowInternalLivePersona: this.properties.allowInternalLivePersona,
        mountSPJoomlaSite: runtime.mountSPJoomlaSite,
        root, options: prepared.options
      });
      if (epoch !== this._epoch) { mounted.dispose(); return; }
      this._mounted = mounted;
      if (!mounted.integrated) { mounted.dispose(); this._mounted = undefined; throw new Error('SPJoomla core has not acknowledged api1 injection.'); }
      return;
    }
    this._host = createSpfxPersonProfileHost({ serviceScope: this.context.serviceScope,
      allowInternalLivePersona: this.properties.allowInternalLivePersona });
    // PoC uses authenticated user identity; no tenant/user data is persisted.
    const user = this.context.pageContext.user;
    await this._host.attach({ element: root, person: { upn: user.email, displayName: user.displayName } });
  }

  onDispose() {
    ++this._epoch;
    this._preparation?.abort();
    try { this._mounted?.dispose(); } finally { try { this._host?.dispose(); } finally { this._runtimeCleanup?.(); } }
  }

  getPropertyPaneConfiguration() {
    return { pages: [{ header: { description: 'Private native profile host — api1' }, groups: [{ groupName: 'Explicit host options', groupFields: [
      PropertyPaneToggle('allowInternalLivePersona', { label: 'Opt in to internal Microsoft LivePersona contract' }),
      PropertyPaneTextField('runtimeEntry', { label: 'Immutable same-origin SPJoomla runtime module URL (empty: authenticated-user PoC)' })
    ] }] }] };
  }
}
