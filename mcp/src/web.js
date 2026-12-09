// Web de saber: buscar y explorar notas, generar el propio token y administrar quién tiene acceso.
//
// Ingreso:
//   - Usuarios del AD (LDAP) que estén en la lista de acceso (tokens.json). Cada uno genera su token del MCP.
//   - El administrador local (saber-admin), con contraseña propia guardada como hash. No depende del AD.
// La sesión va en una cookie HttpOnly. Los POST/PATCH/DELETE exigen la cabecera X-Saber (un sitio ajeno
// no la puede mandar sin CORS) además de SameSite=Strict.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Usuarios, USUARIO_RE } from './usuarios.js';
import { normalizarUsuarioLdap } from './ldap.js';
import { Indexador } from './indexador.js';
import { renderMarkdown } from './render.js';
import { TIPOS, MAX_BYTES, normalizarNombre, urlWeb, esImagen, markdownDe } from './adjuntos.js';

const DIR_WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
const MERMAID = path.join(DIR_WEB, '..', '..', 'vendor', 'mermaid.min.js'); // lo baja el Dockerfile
const FUENTES = path.join(DIR_WEB, '..', '..', 'vendor', 'fuentes');
// HTML y SVG subidos: corren aislados (origen opaco, sin acceso a la sesión ni a la API de saber).
const CSP_AISLADO = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'";
const COOKIE = 'saber_sesion';
const TTL_MS = 12 * 60 * 60 * 1000;
const VENTANA_MS = 15 * 60_000;
const MAX_POR_IP = 10;
const MAX_POR_USUARIO = 3; // por debajo del bloqueo de cuentas típico del AD
const MODOS = { equilibrado: 0.5, palabras: 0, significado: 0.9 };
const ERROR_LOGIN = 'Usuario o contraseña incorrectos, o sin acceso a saber.';

class ErrorHttp extends Error {
  constructor(status, mensaje) { super(mensaje); this.status = status; }
}

function leerCookie(req, nombre) {
  for (const parte of (req.get('cookie') || '').split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nombre) return decodeURIComponent(v.join('='));
  }
  return null;
}

// Cuenta fallos por clave (IP o usuario) dentro de una ventana de tiempo.
class Limitador {
  #mapa = new Map();
  bloqueado(clave, max) {
    const i = this.#mapa.get(clave);
    return Boolean(i && i.n >= max && Date.now() - i.desde < VENTANA_MS);
  }
  fallo(clave) {
    const i = this.#mapa.get(clave);
    if (!i || Date.now() - i.desde >= VENTANA_MS) this.#mapa.set(clave, { n: 1, desde: Date.now() });
    else i.n += 1;
  }
  limpiar(clave) { this.#mapa.delete(clave); }
  purgar() { for (const [k, i] of this.#mapa) if (Date.now() - i.desde >= VENTANA_MS) this.#mapa.delete(k); }
}

export function crearWeb({ usuarios, adminLocal, ldap, indexador, meili, gitea, giteaAdmin, adjuntos, cfg, log }) {
  const router = express.Router();
  const sesiones = new Map(); // sid -> { tipo: 'local' | 'ldap', id, expira }
  const limites = new Limitador();

  const cerrarSesionesDe = (id) => { for (const [sid, s] of sesiones) if (s.tipo === 'ldap' && s.id === id) sesiones.delete(sid); };
  setInterval(() => {
    for (const [sid, s] of sesiones) if (s.expira < Date.now()) sesiones.delete(sid);
    limites.purgar();
  }, 10 * 60_000).unref();

  // Cabeceras de seguridad para todo lo que sirve la web.
  router.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
    next();
  });

  const api = express.Router();
  api.use(express.json({ limit: '100kb' }));
  api.use((req, _res, next) => {
    if (req.method !== 'GET' && req.get('x-saber') !== '1') return next(new ErrorHttp(403, 'Falta la cabecera X-Saber.'));
    next();
  });

  const usuarioDe = (req) => {
    const sid = leerCookie(req, COOKIE);
    const s = sid && sesiones.get(sid);
    if (!s || s.expira < Date.now()) return null;
    const u = s.tipo === 'local' ? adminLocal.datosSesion() : usuarios.obtener(s.id);
    if (!u) { sesiones.delete(sid); return null; }
    s.expira = Date.now() + TTL_MS;
    return u;
  };
  const requiere = (permiso) => (req, _res, next) => {
    const u = usuarioDe(req);
    if (!u) return next(new ErrorHttp(401, 'Ingresá con tu usuario.'));
    if (permiso && !u.permisos.includes(permiso)) return next(new ErrorHttp(403, 'No tenés permiso para esto.'));
    req.usuario = u;
    next();
  };
  const notaVisible = (u, n) => n && !(u.nube && n.interno);

  // --- Sesión ---

  api.post('/login', async (req, res) => {
    const ip = req.ip;
    const entrada = String(req.body?.usuario || '');
    const password = String(req.body?.password || '');
    const usuario = normalizarUsuarioLdap(entrada);
    const claveUsuario = `u:${usuario}`;
    if (limites.bloqueado(ip, MAX_POR_IP) || limites.bloqueado(claveUsuario, MAX_POR_USUARIO)) {
      throw new ErrorHttp(429, 'Demasiados intentos fallidos. Esperá 15 minutos.');
    }
    const fallar = (motivo) => {
      limites.fallo(ip);
      limites.fallo(claveUsuario);
      log(`web: ingreso fallido de "${usuario}" desde ${ip} (${motivo})`);
      throw new ErrorHttp(401, ERROR_LOGIN);
    };

    let sesion;
    if (usuario === adminLocal.usuario) {
      if (!adminLocal.verificar(usuario, password)) fallar('admin local');
      sesion = { tipo: 'local', id: adminLocal.usuario };
    } else {
      // Solo se consulta al AD si el usuario está en la lista: así un desconocido no suma intentos a una cuenta real.
      if (!USUARIO_RE.test(usuario) || !usuarios.obtener(usuario)) fallar('no está en la lista');
      if (!ldap.configurado) throw new ErrorHttp(503, 'El login por LDAP no está configurado.');
      let datos;
      try {
        datos = await ldap.autenticar(usuario, password);
      } catch (e) {
        log(`web: LDAP: ${e.message}`);
        throw new ErrorHttp(502, 'No se pudo contactar al Active Directory. Probá de nuevo en un rato.');
      }
      if (!datos) fallar('LDAP rechazó');
      usuarios.registrarIngreso(usuario, datos);
      sesion = { tipo: 'ldap', id: usuario };
    }

    limites.limpiar(claveUsuario);
    const sid = crypto.randomBytes(32).toString('hex');
    sesiones.set(sid, { ...sesion, expira: Date.now() + TTL_MS });
    // Por HTTPS (Traefik) la cookie va marcada Secure; por HTTP interno (:8080) no se podría.
    res.cookie(COOKIE, sid, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', maxAge: TTL_MS });
    log(`web: ingresó ${sesion.id} (${sesion.tipo}) desde ${ip}`);
    res.json({ ok: true });
  });

  api.post('/logout', (req, res) => {
    const sid = leerCookie(req, COOKIE);
    if (sid) sesiones.delete(sid);
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  api.get('/yo', requiere(), (req, res) => {
    res.json({ usuario: req.usuario, guiaUrl: cfg.guiaUrl, mcpUrl: cfg.mcpUrlPublica });
  });

  // Cada usuario genera (o renueva) su propio token del MCP. El anterior deja de funcionar.
  api.post('/yo/token', requiere(), (req, res) => {
    if (req.usuario.local) throw new ErrorHttp(400, 'El administrador local no usa token del MCP.');
    const token = usuarios.regenerar(req.usuario.id);
    log(`web: ${req.usuario.id} generó un token nuevo`);
    res.json({ token, usuario: usuarios.obtener(req.usuario.id) });
  });

  api.delete('/yo/token', requiere(), (req, res) => {
    if (req.usuario.local) throw new ErrorHttp(400, 'El administrador local no usa token del MCP.');
    usuarios.revocar(req.usuario.id);
    log(`web: ${req.usuario.id} revocó su token`);
    res.json({ usuario: usuarios.obtener(req.usuario.id) });
  });

  // --- Conocimiento ---

  api.get('/buscar', requiere('lectura'), async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 300);
    if (!q) throw new ErrorHttp(400, 'Escribí qué buscar.');
    const ratio = MODOS[req.query.modo] ?? MODOS.equilibrado;
    const filtro = [];
    if (req.query.todas !== '1') filtro.push('estado = "vigente"');
    if (req.usuario.nube) filtro.push('interno = false');
    const tags = String(req.query.tags || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 10);
    if (tags.length) filtro.push(`tags IN [${tags.map((t) => JSON.stringify(t)).join(', ')}]`);
    const hits = await meili.buscarWeb({ q, filtro: filtro.join(' AND ') || undefined, ratio, limite: 25 });
    res.json({ hits });
  });

  api.get('/notas', requiere('lectura'), (req, res) => {
    const notas = [...indexador.notas.values()]
      .filter((n) => notaVisible(req.usuario, n))
      .map((n) => ({
        id: n.id,
        titulo: n.titulo,
        resumen: n.resumen,
        categoria: n.categoria,
        autor: n.autor,
        fecha: n.fecha,
        estado: Indexador.estadoEfectivo(n),
        tags: n.tags,
        interno: n.interno,
        grupo: n.grupo,
        secciones: n.secciones.length,
        adjuntos: n.adjuntos.length,
      }))
      .sort((a, b) => b.fecha.localeCompare(a.fecha) || a.titulo.localeCompare(b.titulo));
    res.json({ notas, categorias: indexador.categorias });
  });

  api.get('/notas/:id', requiere('lectura'), (req, res) => {
    const n = indexador.notas.get(req.params.id);
    if (!notaVisible(req.usuario, n)) throw new ErrorHttp(404, 'No existe esa nota.');
    res.json({
      id: n.id,
      titulo: n.titulo,
      resumen: n.resumen,
      categoria: n.categoria,
      autor: n.autor,
      fecha: n.fecha,
      estado: Indexador.estadoEfectivo(n),
      confianza: n.confianza,
      fuentes: n.fuentes,
      tags: n.tags,
      interno: n.interno,
      reemplaza: n.reemplaza,
      reemplazadaPor: n.reemplazadaPor,
      grupo: n.grupo,
      puedeAdjuntar: req.usuario.permisos.includes('escritura'),
      adjuntos: n.adjuntos.map((a) => ({
        ...a,
        url: urlWeb(n.id, a.archivo),
        imagen: esImagen(a.archivo),
        embed: Boolean(TIPOS[a.tipo]?.aislado) && a.tipo === 'html',
        descarga: Boolean(TIPOS[a.tipo]?.descarga),
        markdown: markdownDe(n.id, a.archivo, a.descripcion || a.archivo),
      })),
      giteaUrl: `${cfg.giteaPublico}/${cfg.repo}/src/branch/main/${n.ruta.split('/').map(encodeURIComponent).join('/')}`,
      secciones: n.secciones.map((s) => ({ slug: s.slug, titulo: s.titulo, html: renderMarkdown(s.contenido) })),
    });
  });

  // --- Adjuntos ---

  api.get('/adjuntos/:nota/:archivo', requiere('lectura'), (req, res) => {
    const n = indexador.notas.get(req.params.nota);
    const ruta = notaVisible(req.usuario, n) && indexador.archivoAdjunto(n.id, req.params.archivo);
    if (!ruta) throw new ErrorHttp(404, 'No existe ese adjunto.');
    const a = n.adjuntos.find((x) => x.archivo === req.params.archivo);
    const tipo = TIPOS[a.tipo];
    res.set({ 'Content-Type': tipo.mime, 'Cache-Control': 'private, max-age=300' });
    if (tipo.aislado) res.set({ 'Content-Security-Policy': CSP_AISLADO, 'X-Frame-Options': 'SAMEORIGIN' });
    if (tipo.descarga) res.attachment(a.archivo);
    res.sendFile(ruta);
  });

  // El cuerpo es el archivo tal cual (application/octet-stream). Nombre y descripción van en la consulta.
  api.post('/notas/:id/adjuntos', requiere('escritura'), express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
    const r = await adjuntos.guardar({
      nota: req.params.id,
      archivo: normalizarNombre(req.query.archivo),
      descripcion: String(req.query.descripcion || ''),
      buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      usuario: req.usuario,
    });
    res.status(201).json(r);
  });

  // --- Administración ---

  const admin = express.Router();
  admin.use(requiere('admin'));

  admin.get('/estado', async (_req, res) => {
    let colaboradores = null;
    try { colaboradores = await gitea.colaboradores(); } catch (e) { log(`web: colaboradores: ${e.message}`); }
    res.json({
      indice: indexador.estado,
      meilisearch: await meili.salud(),
      repo: cfg.repo,
      giteaAdmin: Boolean(giteaAdmin),
      giteaPublico: cfg.giteaPublico,
      colaboradores,
      ldap: {
        configurado: ldap.configurado,
        servidores: ldap.urls,
        dominio: ldap.dominio,
        verificaTls: ldap.verificarTls,
        puedeBuscar: ldap.puedeBuscar,
      },
      adminLocal: { usuario: adminLocal.usuario, configurado: adminLocal.configurado },
    });
  });

  admin.post('/reindexar', (req, res) => {
    indexador.programar(`web (${req.usuario.id})`);
    res.json({ ok: true });
  });

  admin.get('/directorio/:usuario', async (req, res) => {
    const u = normalizarUsuarioLdap(req.params.usuario);
    if (!USUARIO_RE.test(u)) throw new ErrorHttp(400, 'Usuario inválido.');
    let datos;
    try { datos = await ldap.buscarUsuario(u); } catch (e) { throw new ErrorHttp(502, e.message); }
    if (!datos) throw new ErrorHttp(404, `"${u}" no existe en el directorio.`);
    res.json(datos);
  });

  admin.get('/usuarios', (_req, res) => {
    res.json({ usuarios: usuarios.lista() });
  });

  // Alta en la lista de acceso. Con Gitea: crea o vincula la cuenta y la agrega como colaboradora.
  // No genera token: lo genera la persona al entrar con su usuario del AD.
  admin.post('/usuarios', async (req, res) => {
    const b = req.body || {};
    const datos = Usuarios.validar({ ...b, id: normalizarUsuarioLdap(b.id), gitea: null });
    if (usuarios.obtener(datos.id)) throw new ErrorHttp(409, `"${datos.id}" ya tiene acceso.`);
    if (datos.id === adminLocal.usuario) throw new ErrorHttp(400, `"${datos.id}" es el administrador local.`);

    const avisos = [];
    let giteaUsuario = null;
    let giteaPassword = null;
    if (b.giteaVincular) {
      if (!giteaAdmin) throw new ErrorHttp(400, 'Falta GITEA_ADMIN_TOKEN en el .env: no se puede tocar Gitea desde acá.');
      giteaUsuario = String(b.giteaUsuario || datos.id).trim().toLowerCase();
      if (!USUARIO_RE.test(giteaUsuario)) throw new ErrorHttp(400, 'Usuario de Gitea inválido.');
      const permiso = b.giteaPermiso === 'read' ? 'read' : 'write';
      if (await giteaAdmin.usuarioExiste(giteaUsuario)) {
        avisos.push(`La cuenta de Gitea "${giteaUsuario}" ya existía: se usó esa.`);
      } else {
        if (!datos.email) throw new ErrorHttp(400, 'Para crear la cuenta de Gitea hace falta el email.');
        giteaPassword = crypto.randomBytes(12).toString('base64url');
        await giteaAdmin.crearUsuario({ usuario: giteaUsuario, email: datos.email, nombre: datos.nombre, password: giteaPassword });
        avisos.push(`Cuenta de Gitea "${giteaUsuario}" creada. Tiene que cambiar la contraseña al primer ingreso.`);
      }
      await giteaAdmin.agregarColaborador(giteaUsuario, permiso);
      avisos.push(`Agregado como colaborador de ${cfg.repo} con permiso ${permiso === 'write' ? 'de escritura' : 'de lectura'}.`);
    }

    const { usuario } = usuarios.crear({ ...datos, gitea: giteaUsuario });
    avisos.unshift(`"${usuario.id}" ya puede entrar a la web con su usuario de Windows y generar su token.`);
    log(`web: ${req.usuario.id} dio acceso a ${usuario.id}${giteaUsuario ? ` (Gitea ${giteaUsuario})` : ''}`);
    res.status(201).json({ usuario, giteaPassword, avisos });
  });

  admin.patch('/usuarios/:id', (req, res) => {
    const u = usuarios.obtener(req.params.id);
    if (!u) throw new ErrorHttp(404, 'No existe ese usuario.');
    const b = req.body || {};
    const cambios = {};
    for (const k of ['nombre', 'email', 'permisos', 'nube', 'gitea']) if (b[k] !== undefined) cambios[k] = b[k];
    if (cambios.permisos && u.id === req.usuario.id && u.permisos.includes('admin') && !cambios.permisos.includes('admin')) {
      throw new ErrorHttp(400, 'No podés sacarte tu propio permiso de administrador.');
    }
    let id = u.id;
    if (b.id !== undefined) {
      const nuevoId = normalizarUsuarioLdap(b.id);
      if (nuevoId !== id) {
        if (nuevoId === adminLocal.usuario) throw new ErrorHttp(400, `"${nuevoId}" es el administrador local.`);
        if (usuarios.obtener(nuevoId)) throw new ErrorHttp(409, `Ya existe el usuario "${nuevoId}".`);
        usuarios.renombrar(id, nuevoId);
        // Las sesiones abiertas siguen siendo de la misma persona.
        for (const s of sesiones.values()) if (s.tipo === 'ldap' && s.id === id) s.id = nuevoId;
        log(`web: ${req.usuario.id} cambió el usuario del dominio ${id} → ${nuevoId}`);
        id = nuevoId;
      }
    }
    const nuevo = Object.keys(cambios).length ? usuarios.actualizar(id, cambios) : usuarios.obtener(id);
    log(`web: ${req.usuario.id} editó el usuario ${id}`);
    res.json({ usuario: nuevo });
  });

  admin.delete('/usuarios/:id/token', (req, res) => {
    const u = usuarios.obtener(req.params.id);
    if (!u) throw new ErrorHttp(404, 'No existe ese usuario.');
    usuarios.revocar(u.id);
    log(`web: ${req.usuario.id} revocó el token de ${u.id}`);
    res.json({ usuario: usuarios.obtener(u.id) });
  });

  // Baja: revoca el token y el acceso a la web. En Gitea solo quita al colaborador y bloquea el ingreso.
  admin.delete('/usuarios/:id', async (req, res) => {
    const u = usuarios.obtener(req.params.id);
    if (!u) throw new ErrorHttp(404, 'No existe ese usuario.');
    if (u.id === req.usuario.id) throw new ErrorHttp(400, 'No podés quitarte a vos mismo.');

    const avisos = [];
    const errores = [];
    if (u.gitea && (req.query.colaborador === '1' || req.query.bloquear === '1')) {
      if (!giteaAdmin) {
        errores.push('Falta GITEA_ADMIN_TOKEN: no se tocó Gitea.');
      } else {
        if (req.query.colaborador === '1') {
          try { await giteaAdmin.quitarColaborador(u.gitea); avisos.push(`"${u.gitea}" ya no es colaborador de ${cfg.repo}.`); } catch (e) { errores.push(`No se pudo quitar como colaborador: ${e.message}`); }
        }
        if (req.query.bloquear === '1') {
          try { await giteaAdmin.bloquearUsuario(u.gitea, true); avisos.push(`Ingreso a Gitea bloqueado para "${u.gitea}" (la cuenta y sus commits quedan).`); } catch (e) { errores.push(`No se pudo bloquear en Gitea: ${e.message}`); }
        }
      }
    }
    usuarios.quitar(u.id);
    cerrarSesionesDe(u.id);
    avisos.unshift(`"${u.id}" ya no tiene acceso a saber y su token quedó revocado.`);
    log(`web: ${req.usuario.id} quitó a ${u.id}${errores.length ? ` con errores: ${errores.join(' | ')}` : ''}`);
    res.json({ avisos, errores });
  });

  api.use('/admin', admin);
  api.use((_req, _res, next) => next(new ErrorHttp(404, 'No existe.')));
  // eslint-disable-next-line no-unused-vars
  api.use((err, _req, res, _next) => {
    let status;
    let mensaje = err.message;
    if (err instanceof ErrorHttp) status = err.status;
    else if (err.adjunto) status = err.status;
    else if (err.type === 'entity.too.large') { status = 413; mensaje = 'Es demasiado grande (los adjuntos van hasta 10 MB).'; }
    else if (err.type && err.status) status = err.status; // body-parser (JSON inválido)
    else if (err.status) { status = 502; mensaje = `Gitea respondió: ${err.message}`; }
    else if (err instanceof TypeError || err instanceof ReferenceError) status = 500;
    else status = 400; // validaciones (Usuarios.validar, etc.)
    if (status >= 500) log(`web: error ${status}: ${err.message}`);
    res.status(status).json({ error: status === 500 ? 'Error interno.' : mensaje });
  });

  router.use('/api', api);
  // Mermaid se sirve desde el mismo servidor: la página no carga nada de internet.
  router.get('/vendor/mermaid.min.js', (_req, res) => {
    if (!fs.existsSync(MERMAID)) return res.status(404).type('text/plain').send('Mermaid no está instalado.');
    res.sendFile(MERMAID, { maxAge: '1d' });
  });
  // Fuentes de la web (Inter, Space Grotesk, JetBrains Mono), también bajadas por el Dockerfile.
  router.get('/vendor/fuentes/:archivo', (req, res) => {
    if (!/^[a-z-]+\.woff2$/.test(req.params.archivo)) return res.status(404).end();
    const archivo = path.join(FUENTES, req.params.archivo);
    if (!fs.existsSync(archivo)) return res.status(404).end();
    res.type('font/woff2').sendFile(archivo, { maxAge: '30d' });
  });
  router.use(express.static(DIR_WEB, { index: 'index.html', maxAge: '5m' }));
  return router;
}
