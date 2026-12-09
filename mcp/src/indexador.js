// Mantiene un clon del repo kb, parte las notas por sección y sincroniza el índice de Meilisearch.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import matter from 'gray-matter';
import { ID_RE, normalizarFecha, partirSecciones, grupoDe } from './notas.js';
import { rutaAdjunto, extension } from './adjuntos.js';

// Sección extra del índice con las descripciones de los adjuntos de cada nota.
export const SLUG_ADJUNTOS = 'archivos-adjuntos';

// Grupos de la "vista simple". Prioridad: grupos.json del repo > campo grupo de la nota > prefijo del título.
// grupos.json: { "Nombre del grupo": ["id-de-nota", ...], ... }. Así se agrupan notas sin editarlas.
// Una nota reemplazada toma el grupo de la que la reemplaza.
export function aplicarGrupos(notas, grupos, log = () => {}) {
  if (grupos && (typeof grupos !== 'object' || Array.isArray(grupos))) {
    log('aviso: grupos.json tiene que ser un objeto { "grupo": ["id", ...] }: se ignora');
    grupos = null;
  }
  const asignado = new Map();
  for (const [grupo, ids] of Object.entries(grupos || {})) {
    const nombre = String(grupo).trim().slice(0, 80);
    if (!nombre || !Array.isArray(ids)) { log(`aviso: grupos.json: "${grupo}" tiene que ser una lista de ids`); continue; }
    for (const id of ids) {
      if (!notas.has(id)) log(`aviso: grupos.json: "${id}" (${nombre}) no es una nota`);
      else if (asignado.has(id)) log(`aviso: grupos.json: "${id}" está en "${asignado.get(id)}" y en "${nombre}"; queda en el primero`);
      else asignado.set(id, nombre);
    }
  }
  for (const [id, g] of asignado) notas.get(id).grupo = g;

  // Una nota sin grupo que reemplaza a otra agrupada hereda ese grupo (también en cadenas).
  let cambio = true;
  for (let i = 0; cambio && i < notas.size; i++) {
    cambio = false;
    for (const n of notas.values()) {
      const anterior = n.reemplaza ? notas.get(n.reemplaza) : null;
      if (!n.grupo && anterior?.grupo) { n.grupo = anterior.grupo; cambio = true; }
    }
  }

  const grupoFinal = (n, vistos = new Set()) => {
    if (!n.reemplazadaPor || vistos.has(n.id)) return n.grupo;
    vistos.add(n.id);
    const sig = notas.get(n.reemplazadaPor);
    return (sig && grupoFinal(sig, vistos)) || n.grupo;
  };
  const finales = new Map([...notas.values()].map((n) => [n.id, grupoFinal(n)]));
  for (const [id, g] of finales) notas.get(id).grupo = g;
}

const ejecutar = promisify(execFile);

export class Indexador {
  constructor({ meili, giteaUrl, giteaUsuario, giteaToken, repo, dir, log = console.log }) {
    this.meili = meili;
    this.urlRepo = `${giteaUrl.replace(/\/+$/, '')}/${repo}.git`;
    this.dir = dir;
    this.log = log;
    const basic = Buffer.from(`${giteaUsuario}:${giteaToken}`).toString('base64');
    this.cabecera = `http.extraHeader=Authorization: Basic ${basic}`;
    this.secretos = [giteaToken, basic];

    this.notas = new Map(); // id -> nota
    this.categorias = [];
    this.estado = { commit: null, fecha: null, notas: 0, secciones: 0, error: null };
    this.corriendo = false;
    this.pendiente = false;
  }

  #limpiar(texto) {
    let t = String(texto ?? '');
    for (const s of this.secretos) if (s) t = t.split(s).join('***');
    return t.trim();
  }

  async #git(args, cwd) {
    try {
      const { stdout } = await ejecutar('git', ['-c', this.cabecera, ...args], {
        cwd,
        timeout: 120_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
      return stdout.trim();
    } catch (e) {
      // e.message incluye la línea de comando con la cabecera: usar solo stderr, limpio.
      throw new Error(`git ${args[0]} falló: ${this.#limpiar(e.stderr || e.code)}`);
    }
  }

  async #sincronizar() {
    const hayClon = await fs.access(path.join(this.dir, '.git')).then(() => true, () => false);
    if (!hayClon) {
      await fs.rm(this.dir, { recursive: true, force: true });
      await fs.mkdir(path.dirname(this.dir), { recursive: true });
      await this.#git(['clone', '--branch', 'main', '--single-branch', this.urlRepo, this.dir]);
    } else {
      await this.#git(['fetch', '--prune', 'origin', 'main'], this.dir);
      await this.#git(['reset', '--hard', 'origin/main'], this.dir);
      await this.#git(['clean', '-fdx'], this.dir);
    }
    return this.#git(['rev-parse', 'HEAD'], this.dir);
  }

  async #cargarNotas() {
    const base = path.join(this.dir, 'notas');
    const entradas = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
    const categorias = entradas.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort();
    const archivos = (await fs.readdir(base, { recursive: true }).catch(() => []))
      .filter((f) => f.endsWith('.md'))
      .sort();

    const notas = new Map();
    for (const rel of archivos) {
      const partes = rel.split(path.sep);
      const id = path.basename(rel, '.md');
      if (!ID_RE.test(id)) { this.log(`aviso: se ignora notas/${partes.join('/')}: nombre de archivo inválido`); continue; }
      if (notas.has(id)) { this.log(`aviso: id duplicado "${id}" en notas/${partes.join('/')}, se ignora`); continue; }

      const crudo = await fs.readFile(path.join(base, rel), 'utf8');
      let p;
      try { p = matter(crudo); } catch (e) { this.log(`aviso: frontmatter inválido en ${id}: ${String(e.message).split('\n')[0]}`); continue; }
      const d = p.data || {};
      notas.set(id, {
        id,
        ruta: `notas/${partes.join('/')}`,
        categoria: partes.length > 1 ? partes[0] : '',
        crudo,
        titulo: String(d.titulo || id).trim(),
        resumen: String(d.resumen || '').trim(),
        autor: String(d.autor || '').trim(),
        fecha: normalizarFecha(d.fecha),
        estado: String(d.estado || 'vigente').trim(),
        confianza: String(d.confianza || '').trim(),
        fuentes: Array.isArray(d.fuentes) ? d.fuentes.map(String) : [],
        reemplaza: d.reemplaza ? String(d.reemplaza).trim() : null,
        interno: d.interno === true,
        tags: Array.isArray(d.tags) ? d.tags.map((t) => String(t).trim().toLowerCase()) : [],
        grupo: grupoDe(d),
        secciones: partirSecciones(p.content),
        adjuntos: [],
        reemplazadaPor: null,
      });
    }

    // Adjuntos: adjuntos/<nota>/<archivo>, con la descripción en <archivo>.json.
    const dirAdj = path.join(this.dir, 'adjuntos');
    for (const c of await fs.readdir(dirAdj, { withFileTypes: true }).catch(() => [])) {
      if (!c.isDirectory() || !notas.has(c.name)) continue;
      const dirNota = path.join(dirAdj, c.name);
      const nombres = (await fs.readdir(dirNota, { withFileTypes: true }).catch(() => []))
        .filter((f) => f.isFile()).map((f) => f.name);
      const hay = new Set(nombres);
      for (const a of nombres.sort()) {
        if (a.endsWith('.json') || !rutaAdjunto(`adjuntos/${c.name}/${a}`)) continue;
        let meta = {};
        if (hay.has(`${a}.json`)) {
          try { meta = JSON.parse(await fs.readFile(path.join(dirNota, `${a}.json`), 'utf8')); } catch { /* sin descripción */ }
        }
        const st = await fs.stat(path.join(dirNota, a));
        notas.get(c.name).adjuntos.push({
          archivo: a,
          tipo: extension(a),
          tamano: st.size,
          descripcion: String(meta.descripcion || '').trim(),
          autor: String(meta.autor || '').trim(),
          fecha: String(meta.fecha || '').trim(),
        });
      }
    }

    // Una nota con "reemplaza: X" deja a X como reemplazada en el índice, sin tocar su archivo.
    for (const n of notas.values()) {
      if (n.reemplaza && notas.has(n.reemplaza)) notas.get(n.reemplaza).reemplazadaPor = n.id;
    }

    let grupos = null;
    const crudoGrupos = await fs.readFile(path.join(this.dir, 'grupos.json'), 'utf8').catch(() => null);
    if (crudoGrupos) {
      try { grupos = JSON.parse(crudoGrupos); } catch (e) { this.log(`aviso: grupos.json inválido: ${e.message}`); }
    }
    aplicarGrupos(notas, grupos, this.log);
    this.notas = notas;
    this.categorias = categorias;
  }

  // Ruta en disco de un adjunto registrado, o null. Nunca arma rutas con lo que no está en el índice.
  archivoAdjunto(nota, archivo) {
    const n = this.notas.get(nota);
    if (!n?.adjuntos?.some((a) => a.archivo === archivo)) return null;
    return path.join(this.dir, 'adjuntos', nota, archivo);
  }

  static estadoEfectivo(n) {
    return n.reemplazadaPor && n.estado === 'vigente' ? 'reemplazada' : n.estado;
  }

  #documentos() {
    const docs = [];
    for (const n of this.notas.values()) {
      const secciones = [...n.secciones];
      if (n.adjuntos.length) {
        secciones.push({
          slug: SLUG_ADJUNTOS,
          titulo: 'Archivos adjuntos',
          contenido: n.adjuntos.map((a) => `- ${a.archivo}: ${a.descripcion || '(sin descripción)'}`).join('\n'),
        });
      }
      for (const s of secciones) {
        const doc = {
          id: `${n.id}--${s.slug}`,
          ref: `${n.id}#${s.slug}`,
          nota: n.id,
          titulo: n.titulo,
          seccion: s.titulo,
          resumen: n.resumen,
          contenido: s.contenido,
          estado: Indexador.estadoEfectivo(n),
          fecha: n.fecha,
          autor: n.autor,
          interno: n.interno,
          tags: n.tags,
        };
        doc.hash = crypto.createHash('sha1').update(JSON.stringify(doc)).digest('hex');
        docs.push(doc);
      }
    }
    return docs;
  }

  async #reindexar() {
    const t0 = Date.now();
    const commit = await this.#sincronizar();
    await this.#cargarNotas();

    const docs = this.#documentos();
    const existentes = await this.meili.idsYHashes();
    const cambiados = docs.filter((d) => existentes.get(d.id) !== d.hash);
    const nuevos = new Set(docs.map((d) => d.id));
    const sobran = [...existentes.keys()].filter((id) => !nuevos.has(id));
    await this.meili.agregar(cambiados);
    await this.meili.borrar(sobran);

    let sinonimos = false;
    const archivoSin = path.join(this.dir, 'sinonimos.json');
    const crudoSin = await fs.readFile(archivoSin, 'utf8').catch(() => null);
    if (crudoSin) {
      try { sinonimos = await this.meili.sinonimos(JSON.parse(crudoSin)); } catch (e) { this.log(`aviso: sinonimos.json: ${e.message}`); }
    }

    this.estado = {
      commit,
      fecha: new Date().toISOString(),
      notas: this.notas.size,
      secciones: docs.length,
      error: null,
    };
    this.log(`reindexado ${commit.slice(0, 8)}: ${this.notas.size} notas, ${docs.length} secciones, `
      + `${cambiados.length} actualizadas, ${sobran.length} borradas${sinonimos ? ', sinónimos actualizados' : ''} (${Date.now() - t0} ms)`);
  }

  // Pide una reindexación. Si ya hay una en curso, se hace una más al terminar (se agrupan).
  programar(motivo) {
    this.log(`reindexación pedida: ${motivo}`);
    this.pendiente = true;
    if (!this.corriendo) this.#bucle();
  }

  async #bucle() {
    this.corriendo = true;
    while (this.pendiente) {
      this.pendiente = false;
      try {
        await this.#reindexar();
        this.#fallos = 0;
      } catch (e) {
        this.estado = { ...this.estado, error: this.#limpiar(e.message) };
        this.log(`error al reindexar: ${this.estado.error}`);
        this.#reintentar();
      }
    }
    this.corriendo = false;
  }

  // Tras un error (p. ej. Gitea todavía arrancando después de reiniciar la VM) reintenta solo,
  // esperando 10 s, 20 s, 40 s… hasta 5 minutos, sin esperar a la reindexación periódica.
  #fallos = 0;
  #reintento = null;
  #reintentar() {
    if (this.#reintento) return;
    const espera = Math.min(10_000 * 2 ** this.#fallos, 5 * 60_000);
    this.#fallos++;
    this.log(`reintento de indexación en ${Math.round(espera / 1000)} s`);
    this.#reintento = setTimeout(() => { this.#reintento = null; this.programar('reintento'); }, espera);
    this.#reintento.unref?.();
  }
}
