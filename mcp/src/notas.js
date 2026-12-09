// Formato de las notas: ids, secciones, validación y detección de datos sensibles.
import matter from 'gray-matter';

export const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONFIANZAS = ['alta', 'media', 'baja'];
const ORDEN = ['titulo', 'resumen', 'autor', 'fecha', 'fuentes', 'confianza', 'estado', 'reemplaza', 'interno', 'grupo', 'tags'];

export function slug(texto) {
  return String(texto)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'seccion';
}

export function normalizarFecha(f) {
  if (f instanceof Date && !Number.isNaN(f.getTime())) return f.toISOString().slice(0, 10);
  return f == null ? '' : String(f).trim();
}

// Parte el cuerpo por encabezados "## ". Ignora los que están dentro de bloques de código.
// Lo que hay antes del primer ## queda como sección "Introducción". Las secciones vacías se descartan.
export function partirSecciones(cuerpo) {
  const crudas = [];
  let actual = { titulo: 'Introducción', lineas: [] };
  let enCodigo = false;
  for (const linea of cuerpo.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(linea)) enCodigo = !enCodigo;
    const m = !enCodigo && linea.match(/^##(?!#)\s+(.+?)\s*#*\s*$/);
    if (m) {
      crudas.push(actual);
      actual = { titulo: m[1].trim(), lineas: [] };
    } else {
      actual.lineas.push(linea);
    }
  }
  crudas.push(actual);

  const usados = new Map();
  return crudas
    .map((s) => ({ titulo: s.titulo, contenido: s.lineas.join('\n').trim() }))
    .filter((s) => s.contenido)
    .map((s) => {
      const base = slug(s.titulo);
      const n = (usados.get(base) || 0) + 1;
      usados.set(base, n);
      return { ...s, slug: n > 1 ? `${base}-${n}` : base };
    });
}

// Un valor "con pinta de secreto": sin espacios, 6+ caracteres y al menos un dígito.
// Evita falsos positivos como "token: write:repository".
const VALOR = String.raw`["'\x60]?(?=[^\s"'\x60]*\d)[^\s"'\x60]{6,}`;
const SENSIBLES = [
  ['clave privada', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ['contraseña o secreto con valor', new RegExp(String.raw`\b(pass(word|wd)?|pwd|contrase(ñ|n)a|secret[oa]?|token|api[_-]?key|access[_-]?key|client[_-]?secret)\b\s*[:=]\s*` + VALOR, 'i')],
  ['contraseña escrita en el texto', new RegExp(String.raw`\b(contrase(ñ|n)a|password|clave)\s+(es|era|is|was)\s+` + VALOR, 'i')],
  ['credenciales en una URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]+@/i],
  ['token Bearer', /\bbearer\s+[A-Za-z0-9._~+/-]{20,}/i],
  ['clave de AWS', /\bAKIA[0-9A-Z]{16}\b/],
  ['token de GitHub/GitLab', /\b(gh[pousr]_[A-Za-z0-9]{30,}|glpat-[A-Za-z0-9_-]{20,})/],
  ['token de Slack', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['clave de API (sk-)', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['CUIT/CUIL', /\b(20|23|24|27|30|33|34)-?\d{8}-?\d\b/],
  ['DNI', /\bDNI\b\s*(n(ro|°|º)?\.?\s*)?[:#]?\s*\d{1,2}\.?\d{3}\.?\d{3}\b/i],
];
const IP_PRIVADA = /\b(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/;

// Devuelve solo los nombres de lo detectado, nunca el texto, para no repetir el secreto.
export function detectarSensibles(texto, { interno = false } = {}) {
  const hallados = SENSIBLES.filter(([, re]) => re.test(texto)).map(([nombre]) => nombre);
  if (!interno && IP_PRIVADA.test(texto)) hallados.push('IP interna (solo se permite con interno: true)');
  return hallados;
}

const texto = (v) => (typeof v === 'string' ? v.trim() : '');

// Grupo para la "vista simple" de la web: el campo grupo, o el prefijo del título antes de " — ".
// Ej.: "ERP — cierre de mes" queda en el grupo "ERP". Solo cambia cómo se muestran las notas.
export function grupoDe(data) {
  const explicito = texto(data?.grupo);
  if (explicito) return explicito.slice(0, 80);
  const m = texto(data?.titulo).match(/^(.{2,40}?)\s+—\s+\S/);
  return m ? m[1].trim() : '';
}

export function validarNota(markdown) {
  const errores = [];
  if (markdown.length > 60_000) errores.push('La nota supera los 60 KB.');
  if (!/^---\r?\n/.test(markdown)) return { errores: ['Falta el frontmatter (--- ... ---) al principio de la nota.'] };

  let p;
  try {
    p = matter(markdown);
  } catch (e) {
    return { errores: [`Frontmatter inválido: ${String(e.message).split('\n')[0]}`] };
  }
  const d = p.data || {};

  const titulo = texto(d.titulo);
  if (!titulo) errores.push('Falta titulo.');
  else if (titulo.length > 150) errores.push('titulo supera 150 caracteres.');

  const resumen = typeof d.resumen === 'string' ? d.resumen.trim() : '';
  if (!resumen) errores.push('Falta resumen (una línea con el dato concreto).');
  else if (/\n/.test(resumen)) errores.push('resumen tiene que ser una sola línea.');
  else if (resumen.length > 250) errores.push('resumen supera 250 caracteres.');

  const fecha = normalizarFecha(d.fecha);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || Number.isNaN(Date.parse(fecha))) errores.push('fecha tiene que ser AAAA-MM-DD.');

  const fuentes = Array.isArray(d.fuentes) ? d.fuentes.map((f) => String(f).trim()).filter(Boolean) : [];
  if (!fuentes.length) errores.push('Falta fuentes: al menos una URL o documento.');

  const confianza = texto(d.confianza);
  if (!CONFIANZAS.includes(confianza)) errores.push(`confianza tiene que ser ${CONFIANZAS.join(', ')}.`);

  const estado = d.estado == null ? 'vigente' : texto(d.estado);
  if (estado !== 'vigente') errores.push('Una nota nueva va con estado: vigente.');

  let interno = false;
  if (d.interno != null) {
    if (typeof d.interno !== 'boolean') errores.push('interno tiene que ser true o false.');
    else interno = d.interno;
  }

  const tags = Array.isArray(d.tags) ? [...new Set(d.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))] : [];
  if (!tags.length) errores.push('Falta tags: al menos uno.');

  let reemplaza = null;
  if (d.reemplaza != null && String(d.reemplaza).trim()) {
    reemplaza = String(d.reemplaza).trim();
    if (!ID_RE.test(reemplaza)) errores.push('reemplaza tiene que ser el id de una nota (minúsculas y guiones).');
  }

  let grupo = null;
  if (d.grupo != null && String(d.grupo).trim()) {
    grupo = String(d.grupo).trim();
    if (grupo.length > 80 || /\n/.test(grupo)) errores.push('grupo tiene que ser una línea de hasta 80 caracteres.');
  }

  const secciones = partirSecciones(p.content).filter((s) => s.titulo !== 'Introducción');
  if (!secciones.length) errores.push('La nota necesita al menos una sección "## " con contenido.');

  const sensibles = detectarSensibles(markdown, { interno });
  if (sensibles.length) errores.push(`Rechazada por datos sensibles: ${sensibles.join(', ')}. Sacalos de la nota.`);

  const data = { titulo, resumen, autor: '', fecha, fuentes, confianza, estado, reemplaza, interno, grupo, tags };
  return { errores, data, cuerpo: p.content };
}

export function serializarNota(data, cuerpo) {
  const ordenado = Object.fromEntries(ORDEN.filter((k) => k !== 'grupo' || data.grupo).map((k) => [k, data[k] ?? null]));
  return matter.stringify(`\n${cuerpo.trim()}\n`, ordenado);
}
