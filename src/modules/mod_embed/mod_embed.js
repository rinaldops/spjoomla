/*
 * Módulo `mod_embed` — incorpora uma URL externa como "um site dentro do outro".
 *
 * Segurança (contrato do tipo):
 *   - Validação RUNTIME de HTTPS: settings podem chegar legados ou editados
 *     à mão (o `type="url"` do save é defesa em profundidade, nunca a única);
 *     o render nunca confia na URL gravada — `resolveEmbedUrl` decide.
 *   - Rejeitados: esquemas não-https (incluindo executáveis como
 *     javascript:/data:/vbscript:), caracteres de controle, credenciais
 *     (user:pass@host) e URLs protocol-relative (`//host`).
 *   - Modo isolated: `allow-scripts allow-forms` sem `allow-same-origin`.
 *     SharePoint corporativo explícito preserva origem para bootstrap/storage:
 *     um src same-origin com essa combinação tem
 *     acesso à DOM/origem da página hospedeira. Não é isolamento forte.
 *     Não habilitamos `allow-top-navigation*`
 *     (navegaria a aba da página) ou `allow-popups*` (janelas fora do
 *     controle da página). A interação fica dentro do frame; abrir fora é
 *     apenas pelo link de abertura (texto parametrizável via `openLabel`)
 *     gerado pelo próprio módulo.
 *   - Sem promessa de detecção de bloqueio remoto: CSP/X-Frame-Options do
 *     destino falham silenciosamente no navegador; o evento `load` não
 *     distingue quadro bloqueado de quadro renderizado. Por isso todo frame
 *     vem acompanhado do link de abertura e toda recusa de uma legenda
 *     curta acessível.
 */

/* Interação sem escape: scripts e formulários do conteúdo funcionam dentro
 * do frame; nada aqui permite tocar ou abandonar a página hospedeira. */
export const EMBED_SANDBOX = 'allow-scripts allow-forms';
// Corporate mode deliberately shares origin authority with a trusted page.
// Scripts + same-origin is NOT strong sandbox isolation from the parent.
export const SHAREPOINT_EMBED_SANDBOX = 'allow-scripts allow-forms allow-same-origin';

export function resolveSharePointEmbed(url, context = {}) {
  const resolved = resolveEmbedUrl(url);
  if (resolved.state !== 'embed') return resolved;
  let host, target;
  try {
    const documentOrigin = context.documentOrigin ?? context.documentRef?.baseURI ?? globalThis.document?.location?.origin;
    host = new URL(context.webUrl || documentOrigin, documentOrigin);
    target = new URL(resolved.url);
    if (host.protocol !== 'https:' || host.username || host.password || !/^[a-z0-9-]+\.sharepoint\.com$/i.test(host.hostname)) throw new Error();
    if (documentOrigin && new URL(documentOrigin).origin !== host.origin) throw new Error();
  } catch { return { state: 'refused-openable', openableUrl: resolved.url, host: resolved.host, reason: 'corporate-context' }; }
  const path = target.pathname;
  const trusted = target.origin === host.origin &&
    !/%(?:2e|2f|5c|25|00)/i.test(path) &&
    /^\/(?:teams|sites)\/[^/]+\/(?:SitePages|Pages)\/[^/]+\.aspx$/i.test(path) &&
    !/\/(?:login|signin|signout|logout|redirect|accessdenied)\.aspx$/i.test(path) &&
    !Array.from(target.searchParams.keys()).some(key => /^(?:redirect|redirecturl|returnurl|source|url|target|wreply|replyurl)$/i.test(key));
  return trusted ? resolved : { state: 'refused-openable', openableUrl: resolved.url, host: resolved.host, reason: 'corporate-target' };
}

/* Mesma classe de caracteres recusada pelo `type="url"` do núcleo no save
 * (declared-params.js): espaço, barra invertida, controles C0/DEL, aspas e
 * colchetes angulares — o texto bruto é recusado ANTES do parser, fechando
 * `jav\tascript:`, quebras de linha e congêneres. */
const FORBIDDEN_RAW_CHARS = /[\s\\\u0000-\u001f\u007f"'<>]/;
const MAX_URL_LENGTH = 2048;
const HEIGHT_MIN = 200;
const HEIGHT_MAX = 2000;
const HEIGHT_FALLBACK = 600;
const OPEN_LABEL_DEFAULT = 'Ir para o site ->';

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

function clampInt(value, { min, max, fallback }) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  const int = Math.floor(number);
  return Math.max(min, Math.min(max, int));
}

/**
 * Decide o que fazer com a URL configurada. Estados:
 *   empty            — sem URL (estado vazio do módulo);
 *   embed            — URL externa HTTPS permitida no frame;
 *   refused          — recusada para incorporar (sem frame);
 *   refused-openable — recusada para incorporar, porém segura para ABRIR
 *                      em nova aba (http externo, sem credenciais nem
 *                      controles): legenda curta + link.
 *
 * O caminho permitido devolve o `url` NORMALIZADO pelo parser WHATWG (a
 * query sai com percent-encoding canônico); o HTML escapa esse valor uma
 * ÚNICA vez em cada atributo — nada de pré-escape da string de configuração.
 */
export function resolveEmbedUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return { state: 'empty' };
  if (raw.length > MAX_URL_LENGTH) return { state: 'refused', reason: 'length' };
  if (raw.startsWith('//')) return { state: 'refused', reason: 'protocol-relative' };
  if (FORBIDDEN_RAW_CHARS.test(raw)) return { state: 'refused', reason: 'controls' };
  let parsed;
  try { parsed = new URL(raw); } catch { return { state: 'refused', reason: 'invalid' }; }
  if (parsed.username || parsed.password) return { state: 'refused', reason: 'credentials' };
  if (parsed.protocol === 'https:') {
    return parsed.hostname ? { state: 'embed', url: parsed.href, host: parsed.host } : { state: 'refused', reason: 'invalid' };
  }
  if (parsed.protocol === 'http:') {
    return parsed.hostname
      ? { state: 'refused-openable', openableUrl: parsed.href, host: parsed.hostname, reason: 'scheme' }
      : { state: 'refused', reason: 'scheme' };
  }
  /* javascript:, data:, vbscript:, file: e qualquer outro esquema (todos
   * os executáveis inclusos) caem aqui — só https: incorpora. */
  return { state: 'refused', reason: 'scheme' };
}

export function renderEmbed(context = {}) {
  const settings = context.settings ?? {};
  const title = String(settings.title ?? '').trim();
  const openLabel = String(settings.openLabel ?? '').trim() || OPEN_LABEL_DEFAULT;
  const openLink = (url) => `<a class="mod-mj-embed__open" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(openLabel)}">${escapeHtml(openLabel)}</a>`;
  const mode = settings.mode === undefined || settings.mode === null || settings.mode === '' ? 'isolated' : settings.mode;
  const resolved = mode === 'sharepoint' ? resolveSharePointEmbed(settings.url, context) :
    mode === 'isolated' ? resolveEmbedUrl(settings.url) : { state: 'refused', reason: 'mode' };
  const height = clampInt(settings.height, { min: HEIGHT_MIN, max: HEIGHT_MAX, fallback: HEIGHT_FALLBACK });
  const titleMarkup = title ? `<h2 class="mod-mj-embed__title">${escapeHtml(title)}</h2>` : '';
  let body;
  if (resolved.state === 'embed') {
    /* Sem promessa de detecção de quadro bloqueado: se o destino recusar o
     * enquadramento (CSP/X-Frame-Options), o frame fica mudo; o link é a
     * saída garantida em qualquer caso. */
    body = `<iframe class="mod-mj-embed__frame" src="${escapeHtml(resolved.url)}" title="${escapeHtml(title || 'Conteúdo incorporado')}" loading="lazy" referrerpolicy="no-referrer" sandbox="${mode === 'sharepoint' ? SHAREPOINT_EMBED_SANDBOX : EMBED_SANDBOX}" style="height:${height}px"></iframe>
<p class="mod-mj-embed__caption">${openLink(resolved.url)}</p>`;
  } else if (resolved.state === 'refused-openable') {
    body = `<p class="mod-mj-embed__refused" role="note">${mode === 'sharepoint' ? 'Incorporação corporativa recusada: use uma página SitePages/Pages HTTPS da mesma origem SharePoint do host, sem redirecionamento.' : 'Incorporação recusada: apenas endereços https podem ser incorporados.'} ${openLink(resolved.openableUrl)}</p>`;
  } else if (resolved.state === 'refused') {
    body = '<p class="mod-mj-embed__refused" role="note">Incorporação recusada: a URL configurada não é um endereço https externo seguro. Ajuste a configuração do módulo.</p>';
  } else {
    body = '<p class="mod-mj-embed__empty" role="note">Informe uma URL HTTPS para incorporar.</p>';
  }
  return `<section class="mod-mj-embed" data-mj-module="mod_mj_embed">${titleMarkup}<div class="mod-mj-embed__content">${body}</div></section>`;
}

const embedModule = {
  name: 'mod_embed',
  settings: { title: '', url: '', openLabel: OPEN_LABEL_DEFAULT, height: HEIGHT_FALLBACK, mode: 'isolated' },
  settingsSchema: [
    { name: 'title', type: 'text', label: 'Título próprio da seção (vazio oculta)' },
    { name: 'url', type: 'url', label: 'URL HTTPS do conteúdo' },
    { name: 'openLabel', type: 'text', label: 'Texto do botão de abertura', default: OPEN_LABEL_DEFAULT, maxlength: 200 },
    { name: 'height', type: 'number', label: 'Altura (px)' },
    { name: 'mode', type: 'list', label: 'Modo de incorporação', options: [{ value: 'isolated', label: 'Isolado (externo)' }, { value: 'sharepoint', label: 'SharePoint corporativo (confiável)' }] }
  ],
  render(context = {}) { return renderEmbed(context); }
};

export default embedModule;
