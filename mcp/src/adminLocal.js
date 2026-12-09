// Administrador local de la web (no depende del AD). La contraseña se guarda como hash scrypt en /data/admin-local.json.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const N = 16384;
const R = 8;
const P = 1;
const LARGO = 64;

export function hashClave(clave) {
  const sal = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(clave), sal, LARGO, { N, r: R, p: P });
  return `scrypt:${N}:${R}:${P}:${sal.toString('base64url')}:${h.toString('base64url')}`;
}

export function verificarClave(clave, guardado) {
  const [alg, n, r, p, sal, h] = String(guardado ?? '').split(':');
  if (alg !== 'scrypt' || !sal || !h) return false;
  const esperado = Buffer.from(h, 'base64url');
  const calculado = crypto.scryptSync(String(clave), Buffer.from(sal, 'base64url'), esperado.length, { N: Number(n), r: Number(r), p: Number(p) });
  return calculado.length === esperado.length && crypto.timingSafeEqual(calculado, esperado);
}

export class AdminLocal {
  constructor({ archivo, usuario = 'saber-admin' }) {
    this.archivo = archivo;
    this.usuario = usuario.toLowerCase();
  }

  #leer() {
    try { return JSON.parse(fs.readFileSync(this.archivo, 'utf8')); } catch { return null; }
  }

  get configurado() { return Boolean(this.#leer()?.hash); }

  verificar(usuario, clave) {
    if (String(usuario ?? '').trim().toLowerCase() !== this.usuario || !clave) return false;
    const datos = this.#leer();
    return Boolean(datos?.hash) && verificarClave(clave, datos.hash);
  }

  guardar(clave) {
    fs.mkdirSync(path.dirname(this.archivo), { recursive: true });
    const tmp = `${this.archivo}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify({ usuario: this.usuario, hash: hashClave(clave), actualizado: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.archivo);
  }

  datosSesion() {
    return { id: this.usuario, nombre: 'Administrador local', email: '', permisos: ['lectura', 'escritura', 'admin'], nube: false, gitea: null, local: true, tieneToken: false };
  }
}
