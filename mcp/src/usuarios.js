// Usuarios y tokens de acceso. Los tokens se guardan hasheados (SHA-256): el valor se muestra una sola vez.
//
// Formato de tokens.json (versión 2):
// { "version": 2, "usuarios": [ { "id", "nombre", "email", "permisos", "nube", "gitea", "hash", "creado", "tokenCreado" } ] }
//
// El formato viejo ({ "<token>": { "nombre", "permisos", "nube" } }) se convierte solo al leerlo.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const USUARIO_RE = /^[a-z0-9](?:[a-z0-9._-]{0,38}[a-z0-9])?$/;
export const PERMISOS = ['lectura', 'escritura', 'admin'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;

export const hashToken = (token) => crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
export const nuevoToken = () => crypto.randomBytes(32).toString('hex');

function slugUsuario(nombre) {
  return String(nombre).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '').slice(0, 40) || 'usuario';
}

export function desdeLegado(crudo, adminsIniciales = []) {
  const usados = new Set();
  const ahora = new Date().toISOString();
  return Object.entries(crudo).map(([token, info]) => {
    let id = slugUsuario(info.nombre);
    for (let n = 2; usados.has(id); n++) id = `${slugUsuario(info.nombre)}-${n}`;
    usados.add(id);
    const permisos = new Set((Array.isArray(info.permisos) ? info.permisos : []).filter((p) => PERMISOS.includes(p)));
    if (adminsIniciales.includes(id)) permisos.add('admin');
    return {
      id,
      nombre: String(info.nombre),
      email: info.email ? String(info.email) : '',
      permisos: PERMISOS.filter((p) => permisos.has(p)),
      nube: info.nube === true,
      gitea: null,
      hash: hashToken(token),
      creado: ahora,
      tokenCreado: ahora,
    };
  });
}

const publico = ({ hash, ...resto }) => ({ ...resto, permisos: [...resto.permisos], tieneToken: Boolean(hash) });

export class Usuarios {
  #mtime = -1;
  #lista = [];
  #porHash = new Map();

  constructor({ archivo, adminsIniciales = [], log = console.log }) {
    this.archivo = archivo;
    this.adminsIniciales = adminsIniciales;
    this.log = log;
  }

  // Relee el archivo si cambió (también acepta ediciones a mano).
  #leer() {
    let st;
    try {
      st = fs.statSync(this.archivo);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      this.#indexar([]);
      return;
    }
    if (st.mtimeMs === this.#mtime) return;
    const datos = JSON.parse(fs.readFileSync(this.archivo, 'utf8'));
    if (datos && datos.version === 2 && Array.isArray(datos.usuarios)) {
      this.#indexar(datos.usuarios);
      this.#mtime = st.mtimeMs;
    } else {
      const lista = desdeLegado(datos || {}, this.adminsIniciales);
      this.log(`tokens.json: formato viejo convertido (${lista.length} usuarios, tokens hasheados)`);
      this.#indexar(lista);
      this.#guardar();
    }
  }

  #indexar(lista) {
    this.#lista = lista;
    this.#porHash = new Map(lista.filter((u) => u.hash).map((u) => [u.hash, u]));
  }

  #guardar() {
    fs.mkdirSync(path.dirname(this.archivo), { recursive: true });
    const tmp = `${this.archivo}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 2, usuarios: this.#lista }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.archivo);
    this.#mtime = fs.statSync(this.archivo).mtimeMs;
  }

  porToken(token) {
    if (!token) return null;
    this.#leer();
    const u = this.#porHash.get(hashToken(token));
    return u ? publico(u) : null;
  }

  lista() {
    this.#leer();
    return this.#lista.map(publico).sort((a, b) => a.id.localeCompare(b.id));
  }

  obtener(id) {
    this.#leer();
    const u = this.#lista.find((x) => x.id === id);
    return u ? publico(u) : null;
  }

  // Valida y normaliza los campos editables. Tira Error con un mensaje para mostrar.
  static validar(d, { parcial = false } = {}) {
    const out = {};
    if (!parcial || d.id !== undefined) {
      const id = String(d.id ?? '').trim().toLowerCase();
      if (!USUARIO_RE.test(id)) throw new Error('Usuario inválido: minúsculas, números, punto, guion o guion bajo (2 a 40).');
      out.id = id;
    }
    if (!parcial || d.nombre !== undefined) {
      const nombre = String(d.nombre ?? '').trim();
      if (!nombre || nombre.length > 80) throw new Error('El nombre es obligatorio (hasta 80 caracteres).');
      out.nombre = nombre;
    }
    if (!parcial || d.email !== undefined) {
      const email = String(d.email ?? '').trim();
      if (email && !EMAIL_RE.test(email)) throw new Error('Email inválido.');
      out.email = email;
    }
    if (!parcial || d.permisos !== undefined) {
      const permisos = Array.isArray(d.permisos) ? d.permisos : [];
      if (permisos.some((p) => !PERMISOS.includes(p))) throw new Error(`Permisos válidos: ${PERMISOS.join(', ')}.`);
      if (!permisos.length) throw new Error('Elegí al menos un permiso.');
      out.permisos = PERMISOS.filter((p) => permisos.includes(p));
    }
    if (!parcial || d.nube !== undefined) out.nube = d.nube === true;
    if (!parcial || d.gitea !== undefined) {
      const g = d.gitea == null || d.gitea === '' ? null : String(d.gitea).trim().toLowerCase();
      if (g !== null && !USUARIO_RE.test(g)) throw new Error('Usuario de Gitea inválido.');
      out.gitea = g;
    }
    return out;
  }

  // Sin conToken, el usuario queda sin acceso al MCP hasta que genere su token desde la web.
  crear(datos, { conToken = false } = {}) {
    this.#leer();
    const v = Usuarios.validar(datos);
    if (this.#lista.some((u) => u.id === v.id)) throw new Error(`Ya existe el usuario "${v.id}".`);
    const token = conToken ? nuevoToken() : null;
    const ahora = new Date().toISOString();
    const u = { ...v, hash: token ? hashToken(token) : null, creado: ahora, tokenCreado: token ? ahora : null, ultimoIngreso: null };
    this.#indexar([...this.#lista, u]);
    this.#guardar();
    return { usuario: publico(u), token };
  }

  revocar(id) {
    this.#leer();
    const u = this.#lista.find((x) => x.id === id);
    if (!u) throw new Error(`No existe el usuario "${id}".`);
    u.hash = null;
    u.tokenCreado = null;
    this.#indexar(this.#lista);
    this.#guardar();
    return publico(u);
  }

  // Al entrar por LDAP: completa nombre y email si estaban vacíos y anota el ingreso.
  registrarIngreso(id, { nombre, email } = {}) {
    this.#leer();
    const u = this.#lista.find((x) => x.id === id);
    if (!u) return null;
    if (nombre && (!u.nombre || u.nombre === u.id)) u.nombre = String(nombre).slice(0, 80);
    if (email && !u.email) u.email = String(email);
    u.ultimoIngreso = new Date().toISOString();
    this.#guardar();
    return publico(u);
  }

  actualizar(id, cambios) {
    this.#leer();
    const v = Usuarios.validar(cambios, { parcial: true });
    delete v.id;
    const u = this.#lista.find((x) => x.id === id);
    if (!u) throw new Error(`No existe el usuario "${id}".`);
    Object.assign(u, v);
    this.#indexar(this.#lista);
    this.#guardar();
    return publico(u);
  }

  // Cambia el usuario del dominio con el que entra a la web. El token y el resto de los datos siguen igual.
  renombrar(id, nuevoId) {
    this.#leer();
    const { id: nuevo } = Usuarios.validar({ id: nuevoId }, { parcial: true });
    const u = this.#lista.find((x) => x.id === id);
    if (!u) throw new Error(`No existe el usuario "${id}".`);
    if (nuevo === id) return publico(u);
    if (this.#lista.some((x) => x.id === nuevo)) throw new Error(`Ya existe el usuario "${nuevo}".`);
    u.id = nuevo;
    this.#indexar(this.#lista);
    this.#guardar();
    return publico(u);
  }

  regenerar(id) {
    this.#leer();
    const u = this.#lista.find((x) => x.id === id);
    if (!u) throw new Error(`No existe el usuario "${id}".`);
    const token = nuevoToken();
    u.hash = hashToken(token);
    u.tokenCreado = new Date().toISOString();
    this.#indexar(this.#lista);
    this.#guardar();
    return token;
  }

  quitar(id) {
    this.#leer();
    const u = this.#lista.find((x) => x.id === id);
    if (!u) throw new Error(`No existe el usuario "${id}".`);
    this.#indexar(this.#lista.filter((x) => x.id !== id));
    this.#guardar();
    return publico(u);
  }

  cantidadAdmins() {
    this.#leer();
    return this.#lista.filter((u) => u.permisos.includes('admin')).length;
  }
}
