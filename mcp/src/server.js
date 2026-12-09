// HTTP: /mcp (streamable HTTP, sin sesión), /webhook (Gitea), /subir y /bajar (adjuntos), /salud y la web (/, /api).
import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Meili } from './meili.js';
import { Gitea } from './gitea.js';
import { Indexador } from './indexador.js';
import { registrarHerramientas, INSTRUCCIONES } from './herramientas.js';
import { Usuarios } from './usuarios.js';
import { crearWeb } from './web.js';
import { Ldap } from './ldap.js';
import { AdminLocal } from './adminLocal.js';
import { Adjuntos, MAX_BYTES, TIPOS } from './adjuntos.js';

const log = (...a) => console.log(new Date().toISOString(), ...a);

function requerida(nombre) {
  const v = process.env[nombre];
  if (!v) { console.error(`Falta la variable de entorno ${nombre}`); process.exit(1); }
  return v;
}

const cfg = {
  puerto: Number(process.env.PORT || 8080),
  meiliUrl: requerida('MEILI_URL'),
  meiliKey: requerida('MEILI_KEY'),
  giteaUrl: requerida('GITEA_URL'),
  giteaToken: requerida('GITEA_TOKEN'),
  giteaUsuario: process.env.GITEA_USER || 'mcp-bot',
  repo: requerida('KB_REPO'),
  secretoWebhook: requerida('WEBHOOK_SECRET'),
  giteaAdminToken: process.env.GITEA_ADMIN_TOKEN || '',
  giteaPublico: (process.env.GITEA_PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  mcpUrlPublica: process.env.MCP_PUBLIC_URL || 'http://localhost:8080/mcp',
  webPublica: (process.env.WEB_PUBLIC_URL || (process.env.MCP_PUBLIC_URL || 'http://localhost:8080/mcp').replace(/\/mcp\/?$/, '')).replace(/\/+$/, ''),
  guiaUrl: process.env.GUIA_URL || '',
  tokens: process.env.TOKENS_FILE || '/data/tokens.json',
  adminsIniciales: (process.env.ADMIN_INICIAL || '').split(',').map((s) => s.trim()).filter(Boolean),
  dirKb: process.env.KB_DIR || '/data/kb',
  reindexMin: Number(process.env.REINDEX_MINUTOS || 15),
  adminLocalArchivo: process.env.ADMIN_LOCAL_FILE || '/data/admin-local.json',
  adminLocalUsuario: process.env.ADMIN_LOCAL_USUARIO || 'saber-admin',
  ldap: {
    urls: (process.env.LDAP_URLS || '').split(',').map((s) => s.trim()).filter(Boolean),
    dominio: process.env.LDAP_DOMINIO || '',
    baseDn: process.env.LDAP_BASE_DN || '',
    verificarTls: process.env.LDAP_VERIFICAR_TLS !== 'false',
    caArchivo: process.env.LDAP_CA_FILE || '',
    bindUsuario: process.env.LDAP_BIND_USUARIO || '',
    bindPassword: process.env.LDAP_BIND_PASSWORD || '',
  },
};
const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version;

// Usuarios y tokens (hasheados). Se relee solo si el archivo cambia.
const usuarios = new Usuarios({ archivo: cfg.tokens, adminsIniciales: cfg.adminsIniciales, log });

function autenticar(req) {
  const m = (req.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
  return m ? usuarios.porToken(m[1]) : null;
}

const meili = new Meili({ url: cfg.meiliUrl, key: cfg.meiliKey });
const gitea = new Gitea({ url: cfg.giteaUrl, token: cfg.giteaToken, repo: cfg.repo, publico: cfg.giteaPublico });
// Con token de administrador de Gitea, la web puede crear cuentas y manejar colaboradores.
const giteaAdmin = cfg.giteaAdminToken ? new Gitea({ url: cfg.giteaUrl, token: cfg.giteaAdminToken, repo: cfg.repo, publico: cfg.giteaPublico }) : null;
const indexador = new Indexador({
  meili,
  giteaUrl: cfg.giteaUrl,
  giteaUsuario: cfg.giteaUsuario,
  giteaToken: cfg.giteaToken,
  repo: cfg.repo,
  dir: cfg.dirKb,
  log,
});

const adjuntos = new Adjuntos({ gitea, indexador, log });

const app = express();
// Detrás de Traefik: con TRUST_PROXY=<IP del proxy>, req.ip es la IP real del cliente (para los límites de
// intentos y los logs) y req.secure dice si entró por HTTPS. Solo se le cree a esa IP, nunca a cualquiera.
if (process.env.TRUST_PROXY) {
  app.set('trust proxy', process.env.TRUST_PROXY.split(',').map((s) => s.trim()).filter(Boolean));
}
app.disable('x-powered-by');

app.get('/salud', async (_req, res) => {
  const meiliOk = await meili.salud();
  const ok = meiliOk && !indexador.estado.error && indexador.estado.commit !== null;
  res.status(ok ? 200 : 503).json({ ok, version: VERSION, meilisearch: meiliOk, indice: indexador.estado });
});

app.post('/webhook', express.raw({ type: '*/*', limit: '5mb' }), (req, res) => {
  const cuerpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const firma = Buffer.from(req.get('x-gitea-signature') || '');
  const esperada = Buffer.from(crypto.createHmac('sha256', cfg.secretoWebhook).update(cuerpo).digest('hex'));
  if (firma.length !== esperada.length || !crypto.timingSafeEqual(firma, esperada)) {
    log(`webhook rechazado: firma inválida desde ${req.ip}`);
    return res.status(401).json({ error: 'firma inválida' });
  }
  let p;
  try { p = JSON.parse(cuerpo.toString('utf8')); } catch { return res.status(400).json({ error: 'JSON inválido' }); }
  const repo = String(p.repository?.full_name || '').toLowerCase();
  if (p.ref !== 'refs/heads/main' || repo !== cfg.repo.toLowerCase()) {
    return res.json({ ok: true, ignorado: `${repo} ${p.ref}` });
  }
  indexador.programar(`webhook ${String(p.after || '').slice(0, 8)}`);
  res.json({ ok: true });
});

app.post('/mcp', express.json({ limit: '1mb' }), async (req, res) => {
  let usuario;
  try {
    usuario = autenticar(req);
  } catch (e) {
    log(`error leyendo ${cfg.tokens}: ${e.message}`);
    return res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Error interno' }, id: null });
  }
  if (!usuario) {
    return res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'No autorizado' }, id: null });
  }

  // Modo sin sesión: un servidor y un transporte por pedido, con el usuario del token.
  const server = new McpServer({ name: 'saber', version: VERSION }, { instructions: INSTRUCCIONES });
  registrarHerramientas(server, { usuario, indexador, meili, gitea, adjuntos, webPublica: cfg.webPublica, log });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    log(`error en /mcp: ${e.message}`);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Error interno' }, id: null });
  }
});

// Subida de un adjunto desde el disco con la URL de un solo uso que da la herramienta adjuntar:
//   curl.exe --data-binary "@archivo" http://saber.../subir/<ticket>
// El ticket identifica al usuario, la nota, el nombre y la descripción. No lleva token.
app.post('/subir/:ticket', express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
  const t = adjuntos.usarTicket(req.params.ticket);
  if (!t) return res.status(404).type('text/plain').send('URL vencida o ya usada. Pedile a la IA una nueva con adjuntar.\n');
  try {
    const r = await adjuntos.guardar({ ...t, buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0) });
    res.status(201).type('text/plain').send(`Subido: ${r.ruta} (commit ${r.sha.slice(0, 8)}).\nPara mostrarlo en una nota: ${r.markdown}\n`);
  } catch (e) {
    if (!e.adjunto) log(`subir: ${e.message}`);
    res.status(e.adjunto ? e.status : 502).type('text/plain').send(`No se subió: ${e.message}\n`);
  }
});
// eslint-disable-next-line no-unused-vars
app.use('/subir', (err, _req, res, _next) => {
  const grande = err.type === 'entity.too.large';
  res.status(grande ? 413 : 400).type('text/plain').send(grande ? 'No se subió: el archivo supera 10 MB.\n' : `No se subió: ${err.message}\n`);
});

// Descarga de un adjunto al disco con la URL de un solo uso que da la herramienta adjunto (guardar_en_disco):
//   curl.exe -fsSo archivo http://saber.../bajar/<ticket>
// Siempre como descarga y sin ejecutar nada (sandbox), aunque sea HTML. HEAD no gasta el ticket.
app.head('/bajar/:ticket', (_req, res) => res.status(405).set('Allow', 'GET').end());
app.get('/bajar/:ticket', (req, res) => {
  const t = adjuntos.usarDescarga(req.params.ticket);
  const ruta = t && indexador.archivoAdjunto(t.nota, t.archivo);
  if (!ruta) return res.status(404).type('text/plain').send('URL vencida o ya usada. Pedile a la IA una nueva con adjunto.\n');
  const a = indexador.notas.get(t.nota).adjuntos.find((x) => x.archivo === t.archivo);
  res.set({ 'Content-Type': TIPOS[a.tipo]?.mime || 'application/octet-stream', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Cache-Control': 'no-store' });
  res.attachment(t.archivo);
  log(`bajar: ${t.usuario} descargó ${t.nota}/${t.archivo}`);
  res.sendFile(ruta, (e) => { if (e && !res.headersSent) res.status(500).type('text/plain').send('No se pudo leer el adjunto.\n'); });
});

const noPermitido = (_req, res) => res.status(405).set('Allow', 'POST')
  .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Método no permitido' }, id: null });
app.get('/mcp', noPermitido);
app.delete('/mcp', noPermitido);

// Web: buscar, explorar y administrar (todo lo que no es /mcp, /webhook ni /salud).
const ldap = new Ldap({ ...cfg.ldap, log });
const adminLocal = new AdminLocal({ archivo: cfg.adminLocalArchivo, usuario: cfg.adminLocalUsuario });
app.use(crearWeb({ usuarios, adminLocal, ldap, indexador, meili, gitea, giteaAdmin, adjuntos, cfg, log }));

const http = app.listen(cfg.puerto, '0.0.0.0', () => {
  log(`saber-mcp ${VERSION} escuchando en :${cfg.puerto} (repo ${cfg.repo}, Gitea admin ${giteaAdmin ? 'sí' : 'no'})`);
  log(`web: LDAP ${ldap.configurado ? `${ldap.urls.join(', ')} (verificar TLS: ${ldap.verificarTls ? 'sí' : 'NO'})` : 'sin configurar'}; `
    + `admin local "${adminLocal.usuario}" ${adminLocal.configurado ? 'configurado' : 'SIN contraseña'}`);
  try { log(`usuarios: ${usuarios.lista().map((u) => u.id).join(', ') || '(ninguno)'}`); } catch (e) { log(`aviso: no se pudo leer ${cfg.tokens}: ${e.message}`); }
  indexador.programar('arranque');
  if (cfg.reindexMin > 0) setInterval(() => indexador.programar('periódica'), cfg.reindexMin * 60_000).unref();
});

for (const senal of ['SIGTERM', 'SIGINT']) {
  process.on(senal, () => { log(`${senal}: cerrando`); http.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
}
