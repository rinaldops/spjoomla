# SPJOOMLA

CMS JavaScript modular Joomla-like: site público Cassiopeia e painel administrativo
Atum, com transporte de dados substituível e integração opcional SharePoint/SPMIDDLE.
Não é distribuição oficial nem equivalência integral ao Joomla/PHP. O objetivo é
uma distribuição independente, não uma aplicação corporativa; temas corporativos
são extensões opcionais, nunca requisitos do núcleo.

A versão da fonte em `package.json` é **0.2.4**; a 0.2.0 foi a primeira do produto sob o
nome SPJOOMLA. O produto não tem vínculo com o desenvolvimento anterior.

As listas do SharePoint criadas na instalação mantêm o prefixo escolhido no
momento da instalação (`MiniJoomla...` nas instalações já existentes). O nome
do produto não altera esses nomes de lista: uma instalação em uso continua
lendo e gravando nas mesmas listas.

O armazenamento para componentes externos usa schemaVersion 4.

## O que é publicado neste repositório

Somente o código genérico do produto e o indispensável para instalá-lo. Testes,
fixtures, planos, prompts, lições aprendidas, relatórios, capturas e qualquer
arquivo temporário ficam fora do Git (ver `.gitignore`), porque podem reproduzir
conteúdo de instalações reais. Documentos e scripts são privados por padrão: só
entra no repositório o que estiver liberado nominalmente no `.gitignore`, depois
de revisado.

## Limite de versões instaladas

Cada extensão mantém no máximo cinco versões (raízes) instaladas. Ao incluir uma
nova com cinco existentes, a mais antiga por ordem de inclusão é retirada, sem
apagar listas nem itens de dados.

## Características que devem ser preservadas

- Dados → adapter → casos de uso → view models → componentes → template.
  REST não fica embutido na UI. O núcleo executa com adapter fake sem rede.
- Instâncias de módulo são autoritativas; estado, atribuição, agenda, posição,
  ordem e parâmetros têm consumidores no runtime. Plugins ativos têm lifecycle
  e ordem de registro determinística; URL nova exige revisão imutável.
- ETag capturado na abertura protege alterações. Não usar `*`, reescrever campos
  desconhecidos, inventar configuração padrão após corrupção ou repetir escrita
  incerta. Navegação não cancela uma gravação que já entrou no transporte.
- `default`, `cassiopeia`, `corporativo` e `criativo` são templates builtin.
  Templates externos são publicados, registrados e selecionados explicitamente.
- Home somente com módulos: **Configuração global → Página inicial → Exibir
  componente na página inicial** (padrão Sim). Ao desmarcar, remove o componente
  e “Início” automático somente da home, preservando conteúdo, módulos e demais rotas.
- Instalação inicial cria oito listas estritamente verificadas e arquivo
  operacional, **zero linhas de conteúdo/configuração**. Sample Data é opcional e
  separado. Journal durável, preflight e recuperação não autorizam adotar listas
  alheias, apagar conteúdo ou repetir uma intenção sem recibo.
- Videoteca/Forum pertencem a um projeto consumidor externo e estão suspensos; nenhum template ou
  módulo específico de um site é
  defaults ou dependências obrigatórias da instalação genérica.
- Não há ACL própria, PHP/SQL, instalador ZIP de extensões de servidor ou
  equivalência total Joomla. i18n, SEO do host e histórico/check-in de artigo
  não são requisitos implícitos. Permissões reais vêm do backend/host.
- Segredos, dados de instalação e evidências privadas ficam fora da distribuição.
  Operações remotas e publicação têm gates próprios; teste local não os substitui.
- Os 44 tipos de módulo usam chaves `mod_*`; aliases históricos são permanentes.
  Os 24 módulos incorporados de referência vivem em `src/modules`/`src/media`, com
  XML como fonte de parâmetros e importação sob demanda. As classes CSS foram preservadas.
- A montagem pública é completa; os escopos híbridos `header`/`footer` e sua
  ferramenta de atualização foram aposentados. R06 exige opt-in explícito e
  permanece desativado por padrão.

## Executar e contribuir

```powershell
npm run check
npm run release:check
node scripts/serve-local.js
```

Servidor somente leitura em `127.0.0.1:8080`: `/examples/index.html` e
`/examples/admin.html`, com dados demonstrativos em storage local da mesma origem.
Não é servidor de produção. `--port` escolhe outra porta; Git, `tmp/` e docs não
são servidos. As verificações de navegador usam um agente de automação próprio,
inclusive para páginas locais.

Os pacotes `all` e `site` dependem do projeto SPMIDDLE, em uma pasta irmã.

## Instalação SharePoint

O instalador recebe um ZIP pronto, sem exigir Node/Git/CLI para instalar.
O mantenedor o prepara com `node scripts/stage-installation-zip.js --version X.Y.Z`.
Copiar/extrair os assets em SiteAssets, criar duas páginas `.aspx` com Modern
Script Editor e usar os snippets incluídos no pacote. O painel inspeciona e
instala o CMS antes de montar a administração. Extensões e Sample Data são ações
posteriores separadas.

O site usa contêiner dedicado, nunca o corpo inteiro da página SharePoint.
FullBleed é layout de viewport pelo adaptador oficial, não fullscreen nem escape
CSS `100vw`. Releases/assets são imutáveis; atualizar fonte não publica páginas.
Instalação vazia, atualização operacional e reset seguro são fluxos distintos.

## Arquitetura e documentação canônica

- `src/libraries/spjoomla/{core,application,composition,infrastructure,modules,plugins,security}/`:
  configuração/router, casos de uso, composições, adapters, runtime e sanitização.
- `src/components/`, `src/modules/mod_*/`, `src/plugins/`, `src/templates/`:
  componentes públicos e extensões nativas com contratos Joomla-like.
- `src/administrator/components/com_*/` e `src/administrator/templates/atum/`:
  views/controllers administrativos e shell. `com_spjoomla` coordena a aplicação.
- `src/media/`: CSS e vendor TinyMCE; `host-adapters/modern-script-editor/`:
  bootstrap/host/snippets de integração.
- `createSPJoomlaSiteApplication()` está em
  `src/libraries/spjoomla/composition/createSPJoomlaSiteApplication.js`.
  Lifecycle `start()/stop()` é idempotente; imports/handlers tardios não assumem
  controle de uma navegação obsoleta.

Manuais: [linha de colunas](docs/MANUAL-LINHA-DE-COLUNAS.md) e
[histórico de artigos](docs/MANUAL-HISTORICO-ARTIGOS.md).

[Segurança](docs/SECURITY.md) e [avisos de terceiros](docs/THIRD-PARTY-NOTICES.md)
mantêm documentos próprios para preservar seu contrato de distribuição.

## Licença e limites de entrega

Código próprio: **GPL-2.0-or-later**, conforme [LICENSE.md](LICENSE.md).
Terceiros mantêm [avisos e pendências de proveniência](docs/THIRD-PARTY-NOTICES.md).
`private: true` bloqueia publicação acidental no npm, não decide visibilidade Git.
Preparação open source, direitos/marcas, privacidade e fonte/build correspondente
não estão aprovados apenas por testes verdes ou ausência de candidatos no auditor.

A UI do executor de migração assistida e aceites assistivos completos ainda são
pendências explícitas. ARIA, CSS computado, reflow por contêiner ou teclado em
fixture não comprovam zoom real 200/400%, forced-colors, leitor de tela, migração
integral ou rollback em todos os domínios.
