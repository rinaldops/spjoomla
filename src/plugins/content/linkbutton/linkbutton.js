/*
 * Plugin nativo "Botão compacto" (plg_content_linkbutton): estiliza como
 * botão SOMENTE os links `<a>` já marcados pelo próprio autor com a classe
 * `mj-article-link-button` — nunca transforma todo link automaticamente. A
 * marca é aplicada no editor (TinyMCE, "Formatos" > "Botão compacto" — ver
 * src/administrator/components/com_spjoomla/editor.js, style_formats) ou
 * escrita à mão pelo autor em HTML; este plugin NUNCA adiciona a classe
 * sozinho a um link que não a tinha. Uma única classe serve tanto de marca
 * quanto de seletor CSS (nenhuma segunda classe "wrapper" é necessária: o
 * próprio nome, com "article" no meio, já é a raiz de especificidade do CSS
 * escopado, sem depender de aninhamento DOM).
 *
 * Contrato (onContentPrepare, igual a emailcloak/pagebreak/loadmodule):
 * - Entrada: o HTML já sanitizado do campo articletext (introtext/fulltext)
 *   — a MESMA string que o núcleo passaria adiante sem este plugin.
 * - Esta função é ADITIVA e IDEMPOTENTE: ela NUNCA adiciona, remove nem
 *   reordena a classe `mj-article-link-button` em nenhum `<a>` — href/
 *   target/texto/demais classes/atributos do link permanecem exatamente
 *   como o autor escreveu. O papel do plugin é só GARANTIR (quando
 *   habilitado) que a marca sobreviva íntegra à passagem e continuar
 *   reconhecível para o CSS escopado (ver
 *   media/linkbutton/css/linkbutton.css) — nenhuma reescrita de marcação é
 *   necessária porque sanitizeHtml/sanitizeEditorHtml (security/sanitize.js)
 *   já preservam `class` em `<a>` sem allowlist de nomes (regra genérica
 *   `/^[\w -]{1,200}$/`).
 * - Plugin DESABILITADO (não registrado, ou registrado com enabled:false):
 *   onContentPrepare não roda — o HTML sai exatamente como entrou, inclusive
 *   com a classe `mj-article-link-button` presente mas SEM qualquer
 *   garantia/efeito deste plugin; o CSS correspondente só é carregado
 *   quando o plugin está habilitado (ver NATIVE_PLUGIN_STYLES/pluginStyles
 *   em libraries/spjoomla/index.js) — sem o plugin habilitado, a classe
 *   fica como texto inerte, sem nenhum estilo "sempre ligado" por fallback.
 * - Parser HTML seguro, SEM regex executável e SEM eval: usa apenas o mesmo
 *   tipo de varredura por tag/atributo do restante do núcleo (ver
 *   security/sanitize.js), nunca interpretando `class` como código.
 * - Nunca mexe em tabelas, listas ou qualquer outro elemento: só observa/
 *   preserva `<a class="...mj-article-link-button...">`.
 */

// Mesma forma de tag `<a ...>` usada no sanitizador (aspas respeitadas: um
// `>` dentro de um atributo entre aspas não encerra a tag).
const ANCHOR_OPEN = /<a\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
export const LINK_BUTTON_CLASS = 'mj-article-link-button';
const HAS_CLASS = new RegExp(`\\bclass\\s*=\\s*(?:"[^"]*\\b${LINK_BUTTON_CLASS}\\b[^"]*"|'[^']*\\b${LINK_BUTTON_CLASS}\\b[^']*')`, 'i');

/*
 * `markedLinkButtons(html)`: conta quantos `<a>` do HTML já trazem a classe
 * marcadora — usado só por testes/observabilidade, nunca para decidir o que
 * sai (a decisão de estilizar é inteiramente do CSS escopado na classe, não
 * deste contador). Não altera a entrada.
 */
export function markedLinkButtons(html = '') {
  return [...String(html).matchAll(ANCHOR_OPEN)].filter((match) => HAS_CLASS.test(match[0])).length;
}

/*
 * `preserveLinkButtons(html)`: função pura e idempotente exigida pelo
 * contrato onContentPrepare. Devolve o HTML byte a byte idêntico — este
 * plugin não reescreve marcação; ele existe para o catálogo/opt-in
 * (NATIVE_PLUGIN_KEYS) e para acionar o carregamento do CSS escopado
 * (.mj-article-link-button) somente quando habilitado. Mantida como
 * identidade explícita (em vez de omitir o handler) para que `plugins.has
 * ('linkbutton')`/testes de integração possam observar o plugin ativo sem
 * inferir de um handler ausente.
 */
export function preserveLinkButtons(html = '') {
  return String(html);
}

export const linkButtonPlugin = {
  name: 'linkbutton',
  group: 'content',
  events: { onContentPrepare: (text) => preserveLinkButtons(text) }
};
