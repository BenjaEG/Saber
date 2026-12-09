// Adjuntos de las notas: imágenes, HTML (mapas), PDF, CSV, DOCX.
// Viven en el repo kb como adjuntos/<nota>/<archivo>, con su descripción en adjuntos/<nota>/<archivo>.json.
// El MD sigue siendo la fuente de verdad: el adjunto ilustra y su descripción es lo que se indexa.
import crypto from 'node:crypto';
import { detectarSensibles } from './notas.js';
import { correoDe } from './correo.js';

export const TIPOS = {
  png: { mime: 'image/png', imagen: true },
  jpg: { mime: 'image/jpeg', imagen: true },
  jpeg: { mime: 'image/jpeg', imagen: true },
  webp: { mime: 'image/webp', imagen: true },
  gif: { mime: 'image/gif', imagen: true },
  svg: { mime: 'image/svg+xml', imagen: true, texto: true, aislado: true },
  html: { mime: 'text/html; charset=utf-8', texto: true, aislado: true },
  pdf: { mime: 'application/pdf' },
  csv: { mime: 'text/csv; charset=utf-8', texto: true, descarga: true },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', descarga: true },
};
export const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_TEXTO_DIRECTO = 512 * 1024;
export const TICKET_MS = 5 * 60_000;
const ARCHIVO_RE = /^[a-z0-9](?:[a-z0-9._-]{0,78}[a-z0-9])?\.[a-z0-9]{2,5}$/;
const NOTA_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const extension = (archivo) => String(archivo).split('.').pop().toLowerCase();
export const esImagen = (archivo) => Boolean(TIPOS[extension(archivo)]?.imagen);

export class ErrorAdjunto extends Error {
  constructor(mensaje, status = 400) { super(mensaje); this.status = status; this.adjunto = true; }
}

// "Mapa Sucursales (v2).HTML" → "mapa-sucursales-v2.html"
export function normalizarNombre(nombre) {
  const limpio = String(nombre ?? '').split(/[\\/]/).pop().trim();
  const punto = limpio.lastIndexOf('.');
  const base = punto > 0 ? limpio.slice(0, punto) : limpio;
  const ext = punto > 0 ? limpio.slice(punto + 1).toLowerCase() : '';
  const b = base.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '').slice(0, 70) || 'archivo';
  return ext ? `${b}.${ext}` : b;
}

// Reconoce una referencia a un adjunto dentro del markdown de una nota:
//   ../../adjuntos/<nota>/<archivo>   (la forma recomendada: también anda en Gitea)
//   adjuntos/<nota>/<archivo>  o  /adjuntos/<nota>/<archivo>
export function rutaAdjunto(href) {
  const m = String(href ?? '').match(/^(?:\.\.\/)*\/?adjuntos\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([^/?#]+)$/);
  if (!m) return null;
  let archivo;
  try { archivo = decodeURIComponent(m[2]); } catch { return null; }
  return ARCHIVO_RE.test(archivo) && TIPOS[extension(archivo)] ? { nota: m[1], archivo } : null;
}

export const urlWeb = (nota, archivo) => `/api/adjuntos/${encodeURIComponent(nota)}/${encodeURIComponent(archivo)}`;
export const referencia = (nota, archivo) => `../../adjuntos/${nota}/${archivo}`;
export const markdownDe = (nota, archivo, descripcion) => (esImagen(archivo)
  ? `![${descripcion}](${referencia(nota, archivo)})`
  : `[${descripcion}](${referencia(nota, archivo)})`);

// El tipo real se mira en los primeros bytes, no solo en la extensión.
const empieza = (buf, ...bytes) => bytes.every((b, i) => buf[i] === b);
const FIRMAS = {
  png: (b) => empieza(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
  jpg: (b) => empieza(b, 0xff, 0xd8, 0xff),
  jpeg: (b) => empieza(b, 0xff, 0xd8, 0xff),
  gif: (b) => b.subarray(0, 4).toString('latin1') === 'GIF8',
  webp: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  pdf: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  docx: (b) => empieza(b, 0x50, 0x4b, 0x03, 0x04),
};

function textoUtf8(buf) {
  try {
    const t = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return t.includes('\u0000') ? null : t.replace(/^﻿/, '');
  } catch {
    return null;
  }
}

export function validarDatos({ archivo, descripcion }) {
  const errores = [];
  if (!ARCHIVO_RE.test(archivo || '')) errores.push('Nombre de archivo inválido: minúsculas, números, punto, guion o guion bajo, con extensión.');
  else if (!TIPOS[extension(archivo)]) errores.push(`Tipo no permitido. Se aceptan: ${Object.keys(TIPOS).join(', ')}.`);
  const d = String(descripcion ?? '').trim();
  if (d.length < 3 || d.length > 300 || /\n/.test(d)) errores.push('La descripción es obligatoria: una línea de 3 a 300 caracteres que diga qué muestra.');
  return errores;
}

// Valida nombre, descripción, tamaño, tipo real y datos sensibles. Devuelve la lista de errores.
export function validarAdjunto({ archivo, descripcion, buffer, interno = false }) {
  const errores = validarDatos({ archivo, descripcion });
  const sensiblesDesc = detectarSensibles(String(descripcion ?? ''), { interno });
  if (sensiblesDesc.length) errores.push(`La descripción tiene datos sensibles: ${sensiblesDesc.join(', ')}.`);
  if (!buffer?.length) errores.push('El archivo está vacío.');
  else if (buffer.length > MAX_BYTES) errores.push(`El archivo supera ${MAX_BYTES / 1024 / 1024} MB.`);
  if (errores.length) return errores;

  const ext = extension(archivo);
  const tipo = TIPOS[ext];
  if (tipo.texto) {
    const t = textoUtf8(buffer);
    if (t === null) return [`El archivo no es texto UTF-8, no parece un .${ext}.`];
    if (ext === 'svg' && !/<svg[\s>]/i.test(t)) return ['El archivo no parece un SVG.'];
    if (ext === 'html' && !/<(!doctype|html|head|body|div|script|svg|table|p)\b/i.test(t)) return ['El archivo no parece un HTML.'];
    const sensibles = detectarSensibles(t, { interno });
    if (sensibles.length) return [`Rechazado por datos sensibles: ${sensibles.join(', ')}. Sacalos del archivo.`];
  } else if (FIRMAS[ext] && !FIRMAS[ext](buffer)) {
    return [`El contenido no corresponde a un .${ext}.`];
  }
  return [];
}

export class Adjuntos {
  constructor({ gitea, indexador, log = () => {} }) {
    this.gitea = gitea;
    this.indexador = indexador;
    this.log = log;
    this.tickets = new Map();
    this.descargas = new Map();
    this.recientes = new Map(); // notas recién propuestas que el índice todavía no cargó
  }

  // proponer avisa las notas que acaba de crear, para poder adjuntarles algo enseguida.
  recordar(id, { interno = false } = {}) {
    this.recientes.set(id, { id, interno, adjuntos: [], expira: Date.now() + 10 * 60_000 });
  }

  nota(id, usuario) {
    if (!NOTA_RE.test(id || '')) return null;
    let n = this.indexador.notas.get(id);
    if (!n) {
      const r = this.recientes.get(id);
      n = r && r.expira > Date.now() ? r : null;
    }
    if (!n || (usuario?.nube && n.interno)) return null;
    return n;
  }

  // Revisa todo lo que se puede revisar antes de tener el archivo.
  revisar({ nota, archivo, descripcion, usuario }) {
    const n = this.nota(nota, usuario);
    if (!n) return { n: null, errores: [`No existe la nota "${nota}".`] };
    const errores = validarDatos({ archivo, descripcion });
    if (!errores.length && (n.adjuntos || []).some((a) => a.archivo === archivo)) {
      errores.push(`La nota "${nota}" ya tiene un adjunto "${archivo}". Los adjuntos no se pisan: usá otro nombre.`);
    }
    return { n, errores };
  }

  async guardar({ nota, archivo, descripcion, buffer, usuario }) {
    const { n, errores } = this.revisar({ nota, archivo, descripcion, usuario });
    if (errores.length) throw new ErrorAdjunto(errores.join(' '), n ? 400 : 404);
    const fallas = validarAdjunto({ archivo, descripcion, buffer, interno: n.interno });
    if (fallas.length) throw new ErrorAdjunto(fallas.join(' '));

    const desc = String(descripcion).trim();
    const meta = { descripcion: desc, autor: usuario.nombre, fecha: new Date().toISOString().slice(0, 10) };
    const ruta = `adjuntos/${nota}/${archivo}`;
    let r;
    try {
      r = await this.gitea.crearArchivos({
        archivos: [
          { archivo: ruta, contenido: buffer },
          { archivo: `${ruta}.json`, contenido: `${JSON.stringify(meta, null, 2)}\n` },
        ],
        mensaje: `adjunto: ${nota}/${archivo}`,
        autor: { name: usuario.nombre, email: correoDe(usuario) },
      });
    } catch (e) {
      if (e.status === 422 || e.status === 409) throw new ErrorAdjunto(`Ya existe ${ruta} en el repo. Usá otro nombre.`, 409);
      throw e;
    }
    this.indexador.programar(`adjunto ${nota}/${archivo}`);
    this.log(`adjunto de ${usuario.nombre}: ${ruta} (${buffer.length} bytes) ${r.sha.slice(0, 8)}`);
    return { ruta, sha: r.sha, markdown: markdownDe(nota, archivo, desc), url: urlWeb(nota, archivo) };
  }

  // URL de un solo uso para subir un archivo desde el disco, sin token. Vence en 5 minutos.
  ticket({ usuario, nota, archivo, descripcion }) {
    const ahora = Date.now();
    for (const [k, t] of this.tickets) if (t.expira < ahora) this.tickets.delete(k);
    const id = crypto.randomBytes(24).toString('base64url');
    this.tickets.set(id, { usuario, nota, archivo, descripcion: String(descripcion).trim(), expira: ahora + TICKET_MS });
    return id;
  }

  // Se consume al primer uso, salga bien o mal.
  usarTicket(id) {
    const t = this.tickets.get(id);
    this.tickets.delete(id);
    return t && t.expira >= Date.now() ? t : null;
  }

  // URL de un solo uso para bajar un adjunto al disco (curl desde la terminal de la IA), sin token.
  // Va en un mapa aparte: un ticket de descarga nunca sirve para subir, ni al revés.
  ticketDescarga({ usuario, nota, archivo }) {
    const ahora = Date.now();
    for (const [k, t] of this.descargas) if (t.expira < ahora) this.descargas.delete(k);
    const id = crypto.randomBytes(24).toString('base64url');
    this.descargas.set(id, { usuario: usuario.nombre, nota, archivo, expira: ahora + TICKET_MS });
    return id;
  }

  usarDescarga(id) {
    const t = this.descargas.get(id);
    this.descargas.delete(id);
    return t && t.expira >= Date.now() ? t : null;
  }
}
