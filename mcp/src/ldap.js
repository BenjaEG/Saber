// Autenticación contra Active Directory por LDAP(S).
// El usuario se autentica con su propia cuenta (bind como usuario@dominio): no hace falta cuenta de servicio.
// Una cuenta de servicio (opcional) solo sirve para buscar usuarios desde la administración.
import fs from 'node:fs';
import { Client, InvalidCredentialsError, EqualityFilter, AndFilter } from 'ldapts';

const UAC_DESHABILITADA = 0x2;

const texto = (v) => {
  if (Array.isArray(v)) return texto(v[0]);
  if (v == null) return '';
  return Buffer.isBuffer(v) ? v.toString('utf8') : String(v);
};

// Acepta "usuario", "DOMINIO\usuario" o "usuario@dominio" y devuelve "usuario" en minúsculas.
export function normalizarUsuarioLdap(entrada) {
  let u = String(entrada ?? '').trim().toLowerCase();
  const barra = u.lastIndexOf('\\');
  if (barra >= 0) u = u.slice(barra + 1);
  const arroba = u.indexOf('@');
  if (arroba >= 0) u = u.slice(0, arroba);
  return u;
}

export class Ldap {
  constructor({ urls = [], dominio = '', baseDn = '', verificarTls = true, caArchivo = '', bindUsuario = '', bindPassword = '', log = console.log }) {
    this.urls = urls;
    this.dominio = dominio;
    this.baseDn = baseDn;
    this.verificarTls = verificarTls;
    this.caArchivo = caArchivo;
    this.bindUsuario = bindUsuario;
    this.bindPassword = bindPassword;
    this.log = log;
  }

  get configurado() { return Boolean(this.urls.length && this.dominio && this.baseDn); }
  get puedeBuscar() { return this.configurado && Boolean(this.bindUsuario && this.bindPassword); }

  #tls() {
    const o = { rejectUnauthorized: this.verificarTls };
    if (this.caArchivo) o.ca = [fs.readFileSync(this.caArchivo)];
    return o;
  }

  // Prueba los servidores en orden; pasa al siguiente solo si falla la conexión, no si la contraseña es incorrecta.
  async #conectar(fn) {
    let ultimo;
    for (const url of this.urls) {
      const cliente = new Client({ url, timeout: 8000, connectTimeout: 4000, tlsOptions: this.#tls() });
      try {
        return await fn(cliente);
      } catch (e) {
        if (e instanceof InvalidCredentialsError) throw e;
        ultimo = e;
        this.log(`ldap: ${url}: ${e.message}`);
      } finally {
        try { await cliente.unbind(); } catch { /* ya cerrada */ }
      }
    }
    throw new Error(`No se pudo contactar al directorio: ${ultimo?.message ?? 'sin servidores'}`);
  }

  async #buscar(cliente, usuario) {
    const { searchEntries } = await cliente.search(this.baseDn, {
      scope: 'sub',
      filter: new AndFilter({
        filters: [
          new EqualityFilter({ attribute: 'objectCategory', value: 'person' }),
          new EqualityFilter({ attribute: 'sAMAccountName', value: usuario }),
        ],
      }),
      attributes: ['sAMAccountName', 'displayName', 'mail', 'userAccountControl'],
    });
    const e = searchEntries[0];
    if (!e) return null;
    return {
      usuario: texto(e.sAMAccountName).toLowerCase(),
      nombre: texto(e.displayName),
      email: texto(e.mail),
      deshabilitada: (Number(texto(e.userAccountControl)) & UAC_DESHABILITADA) !== 0,
    };
  }

  // Devuelve { usuario, nombre, email } si la contraseña es correcta y la cuenta está habilitada; si no, null.
  // Tira Error si no se puede contactar a ningún servidor.
  async autenticar(usuario, password) {
    // Una contraseña vacía haría un bind anónimo, que el servidor acepta: nunca se intenta.
    if (!this.configurado || !usuario || !password) return null;
    try {
      return await this.#conectar(async (c) => {
        await c.bind(`${usuario}@${this.dominio}`, password);
        const d = await this.#buscar(c, usuario);
        return d && !d.deshabilitada ? d : null;
      });
    } catch (e) {
      if (e instanceof InvalidCredentialsError) return null;
      throw e;
    }
  }

  // Busca un usuario con la cuenta de servicio (para completar nombre y email en la administración).
  async buscarUsuario(usuario) {
    if (!this.puedeBuscar) throw new Error('Falta la cuenta de servicio LDAP (LDAP_BIND_USUARIO y LDAP_BIND_PASSWORD).');
    const dn = /[@=]/.test(this.bindUsuario) ? this.bindUsuario : `${this.bindUsuario}@${this.dominio}`;
    try {
      return await this.#conectar(async (c) => {
        await c.bind(dn, this.bindPassword);
        return this.#buscar(c, usuario);
      });
    } catch (e) {
      if (e instanceof InvalidCredentialsError) throw new Error('La cuenta de servicio LDAP fue rechazada.');
      throw e;
    }
  }
}
