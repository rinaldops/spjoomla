# SPJoomla personProfileHost SPFx — PoC privado 0.1.0

**Atualização:** o projeto agora inclui pipeline Microsoft SPFx 1.21.1 real e
gera `.sppkg` com `npm run build:spfx`.
As seções abaixo descrevem o PoC AMD inicial e plano histórico, não o estado
atual de empacotamento/core/People. Opt-in, `open: false` e limites internos
continuam válidos.

Pacote independente, `private: true`, opt-in, contrato **apiVersion 1**. Compila
um webpart wrapper AMD que usa **`this.context.serviceScope` autêntico** e
`SPComponentLoader` importado de `@microsoft/sp-loader`. Sem alterar o upstream
público `sp-dev-fx-webparts`, o núcleo ou People nesta frente.

## Executar / compilar

```powershell
# Dentro desta pasta; feed npm definido em .npmrc, TLS habilitado.
npm install --ignore-scripts --no-audit --no-fund
npm run build
```

O build com esbuild externaliza SPFx, React e ReactDOM. Gera
`dist/person-profile-host.js` (AMD), `dist/manifest.template.json` e
`dist/build-evidence.json` (SHA-256). Dependências runtime são peers opcionais
porque **o host SPFx deve resolvê-las**, nunca globals pesquisadas na página.
As versões 1.22.0/17.0.1 são o alvo declarado deste PoC, não certificação do
tenant. Não há `sppkg` instalável nem manifest loader inventado: o pipeline SPFx
privado deve gerar loader resources/manifest com versões reais e empacotar.

### PoC nativo no host real

1. Incorporar `src/PersonProfileHostWebPart.js` no projeto SPFx privado escolhido
   pelo coordenador, mantendo seu manifest/ID e pipeline. Não incluir no catálogo
   público nem instalar ZIP manualmente no tenant.
2. Configurar explicitamente `allowInternalLivePersona: true`; `runtimeEntry`
   vazio monta um botão para o usuário autenticado, sem persistir sua identidade.
3. Clicar/hover/focar o botão: **o próprio LivePersonaCard controla a abertura**.
   Conferir cartão, teclado, fechar, console e navegação SPA na página autorizada.
4. Só depois da propagação do port no core, configurar `runtimeEntry` como módulo
   HTTPS, mesma origem, URL imutável sem query/hash/credenciais. Esse módulo de
   código aprovado exporta `mountSPJoomlaSite` e `siteOptions`; não lê código
   de campo de lista. `siteOptions` usa a instalação existente, não provisiona.

O wrapper monta **um site SPJoomla completo na própria `domElement`**;
preserva canvas e demais webparts, sem uma People nativa externa/híbrida. A
montagem exige handshake `application.personProfileHost === port`: o core atual
ainda não o faz, e o wrapper falha visivelmente em vez de alegar integração.

## API e limite comprovável

`createSpfxPersonProfileHost({ serviceScope, allowInternalLivePersona: true })`:

```js
const attachment = await personProfileHost.attach({
  element: emptyDedicatedElement,
  person: { upn, displayName },
  signal: controller.signal,
  onCardOpen, onCardClose
});
attachment.dispose(); // ou abort(); idempotente
personProfileHost.dispose(); // impede novas montagens
```

| Capacidade api1 | Estado |
| --- | --- |
| `attach` | true; renderiza componente nativo e botão filho |
| `open` | false; método rejeita com `capability-unavailable` |
| `dispose` / `abort` | true; cancela espera local, desmonta e libera montagem tardia |
| `expandedModal` | false; nenhuma API imperativa verificada |

`AbortSignal` cancela a **montagem/espera local**, não uma requisição interna de
Microsoft já em andamento. O port aceita somente slots vazios dedicados, não
sequestra elementos existentes do People. O componente recebe UPN, scope real
e callbacks; nomes entram como texto React. Não entrega nem simula Files,
presença, Graph, fotos ou `PersonalUrl` do OneDrive. Não há token, URL assinada,
contexto fabricado, ReactDOM probing ou serviço oculto em `window`.

### Dependência Microsoft interna, explicitamente opt-in

`INTERNAL_CONTRACT` versiona o módulo
`437c7dc1-e310-441e-8282-1142ed448cf0`, export `LivePersonaCard`, props
`serviceScope/upn/onCardOpen/onCardClose`, children como alvo. O GUID é uma
identidade de componente Microsoft, não de um tenant. O loader é público; a
export/props do cartão **não constituem API Microsoft pública estável**. Valida
export em runtime; rejeita falha e permite retry em montagem posterior. A opção
interna vem do host aprovado, não das settings do módulo People.

Evidência de fonte (leitura local, nenhuma modificação/copiar implementação):

- `../../../sp-dev-fx-webparts/samples/react-tree-orgchart/src/webparts/treeOrgChart/components/TreeOrgChart.tsx`,
  linhas 79–113: loader público, mesmo GUID, `serviceScope` real e children.
- `../../../sp-dev-fx-webparts/samples/react-questions-and-answers/src/webparts/questions/components/LivePersonaCard/LivePersonaCard.tsx`,
  linhas 89–114: export React, UPN e callbacks.
- PnP `LivePersona` também é usado pelo exemplo `react-group-members-webpart`;
  não adicionamos todo o pacote PnP para obter o mesmo encapsulamento mínimo.

Essas fontes comprovam **padrão attach**, não método `open()`/modal expandido.
Os testes de boundary substituem módulos públicos para verificar wiring,
identidade do scope, texto, lifecycle e falhas. **Não comprovam visual nem
disponibilidade no tenant**; não houve navegador/publicação nesta frente.

## Publicação e rollback a decidir pelo coordenador

**Mesmo MSE host:** um fork privado do MSE recebe `this.context.serviceScope` e
chama `mountWithPersonProfile` por import explícito. Um snippet MSE atual que
não recebe context não pode recuperar scope via DOM, globals ou probing.

**Wrapper que substitui MSE:** usar este webpart no mesmo slot do canvas,
montando o SPJoomla completo e reaproveitando opções/transportes autorizados.
Preservar layout através dos adapters de layout já existentes, sem CSS global
ou alteração de schema/listas/artigos. Estratégia preferida para PoC por não
depender de acesso a código do MSE instalado.

Antes de publicar, coordenador define projeto/pipeline privado, versão SPFx
efetiva, destino tenant/site/page e escopo de app catalog. Gerar bundle/sppkg
com fonte correspondente; validar attach real (incluindo teclado/SPA e print),
depois ativação People com core integrado. Reversão: reinstalar/reselecionar o
host anterior e o runtime imutável anterior, sem mudança de dados. O opt-in e
o build local **não** autorizam appcatalog shared ou release ativa.
