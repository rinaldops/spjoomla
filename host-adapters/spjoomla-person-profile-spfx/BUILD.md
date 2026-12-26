# Person profile SPFx host

Optional SPFx 1.21.1 host for the SPJoomla `personProfileHost` api1 port.
The runtime port stays outside persisted application configuration and belongs
to the host. Native attachment requires explicit `allowInternalLivePersona`
opt-in and the authentic SPFx service scope.

## Local build and verification

```powershell
npm install --ignore-scripts --no-audit --no-fund
npm run test:focused
npm run build:spfx
```

Configure any required package registry locally. Registry credentials and
environment-specific configuration are not part of these sources. Installation
creates the local package lock used by build evidence. The SPFx script uses the
pinned Windows Node 22.14.0 toolchain and genuine Microsoft `clean`, `bundle
--ship`, and `package-solution --ship` tasks.

`npm run build` produces the earlier AMD proof of concept; it does not produce
an installable SPFx package. Generated bundles, manifests, packages, dependency
trees and local evidence are build outputs.

## Contract and licensing

`attach` mounts into an empty dedicated element and returns a disposable handle.
Abort and disposal release attachments, including late mounts. `open` and
`expandedModal` are unavailable capabilities. The internal Microsoft
`LivePersonaCard` export is checked at runtime and is not a stable public API.
Its component identifier is a Microsoft component identity, not a tenant ID.

Microsoft SPFx, React, ReactDOM and build tools are imported dependencies governed
by their respective package licenses; their implementations are not copied here.
These adapter sources follow the repository's GPL-2.0-or-later license in
`../../LICENSE.md`. Local tests cover boundary wiring and lifecycle with synthetic
fixtures; they do not establish native card availability in a deployed tenant.

The SPJoomla source version 0.26.9 includes People, OrgTree and Embed modules,
the api1 host handshake, and the accepted organogram ordering/layout changes.
Operational deployment evidence stays outside the source repository.
