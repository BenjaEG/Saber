// Markdown → HTML para la web. El HTML crudo de las notas se escapa y solo se aceptan links http(s), mailto, anclas
// y adjuntos de saber (adjuntos/<nota>/<archivo>), que se sirven por /api/adjuntos con la sesión.
//   - Imagen adjunta: se muestra dentro de la nota.
//   - HTML adjunto (mapas): link con data-embed; la web lo muestra en un iframe aislado.
//   - Bloques ```mermaid: la web los dibuja.
import { Marked } from 'marked';
import { rutaAdjunto, urlWeb, esImagen, extension, TIPOS } from './adjuntos.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const LINK_SEGURO = /^(https?:|mailto:|#)/i;

const md = new Marked({ gfm: true, async: false });
md.use({
  renderer: {
    html({ text }) {
      return esc(text);
    },
    link({ href, title, tokens }) {
      const texto = this.parser.parseInline(tokens);
      const t = title ? ` title="${esc(title)}"` : '';
      const adj = rutaAdjunto(href);
      if (adj) {
        const tipo = extension(adj.archivo);
        const embed = TIPOS[tipo].aislado ? ' data-embed="1"' : '';
        const descarga = TIPOS[tipo].descarga ? ' download' : '';
        return `<a href="${esc(urlWeb(adj.nota, adj.archivo))}"${t} class="adjunto" data-tipo="${esc(tipo)}"${embed}${descarga} target="_blank" rel="noopener">${texto}</a>`;
      }
      if (!href || !LINK_SEGURO.test(href)) return texto;
      return `<a href="${esc(href)}"${t} target="_blank" rel="noopener noreferrer">${texto}</a>`;
    },
    image({ href, title, text }) {
      const adj = rutaAdjunto(href);
      if (adj && esImagen(adj.archivo)) {
        const src = esc(urlWeb(adj.nota, adj.archivo));
        const t = title ? ` title="${esc(title)}"` : '';
        return `<a href="${src}" class="imagen" target="_blank" rel="noopener"><img src="${src}" alt="${esc(text)}"${t} loading="lazy"></a>`;
      }
      // Imágenes externas: no se cargan (privacidad y CSP); se muestran como link.
      if (!href || !/^https?:/i.test(href)) return esc(text);
      return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">[imagen: ${esc(text)}]</a>`;
    },
    code({ text, lang }) {
      if (String(lang || '').trim().toLowerCase() === 'mermaid') return `<pre class="mermaid-fuente">${esc(text)}</pre>\n`;
      return false; // el render normal de marked
    },
  },
});

export function renderMarkdown(texto) {
  return md.parse(String(texto ?? ''));
}
