import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Adjuntos, normalizarNombre, rutaAdjunto, validarAdjunto, markdownDe,
} from '../src/adjuntos.js';
import { renderMarkdown } from '../src/render.js';
import { grupoDe, validarNota, serializarNota } from '../src/notas.js';
import { listarAdjuntos, lineaAdjuntos, gruposVigentes, formatearResultados } from '../src/herramientas.js';
import { aplicarGrupos } from '../src/indexador.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const HTML = Buffer.from('<!doctype html><html><body><div id="mapa"></div><script>L.map("mapa")</script></body></html>');

test('normaliza nombres de archivo', () => {
  assert.equal(normalizarNombre('Mapa Sucursales (v2).HTML'), 'mapa-sucursales-v2.html');
  assert.equal(normalizarNombre('C:\\Users\\x\\Topología Red.png'), 'topologia-red.png');
  assert.equal(normalizarNombre('../../etc/passwd'), 'passwd');
});

test('reconoce referencias a adjuntos y nada más', () => {
  assert.deepEqual(rutaAdjunto('../../adjuntos/red-sucursales/mapa.html'), { nota: 'red-sucursales', archivo: 'mapa.html' });
  assert.deepEqual(rutaAdjunto('adjuntos/red-sucursales/topologia.png'), { nota: 'red-sucursales', archivo: 'topologia.png' });
  assert.equal(rutaAdjunto('adjuntos/red/../../.env'), null);
  assert.equal(rutaAdjunto('adjuntos/red/script.js'), null, 'tipo no permitido');
  assert.equal(rutaAdjunto('https://x.com/adjuntos/a/b.png'), null);
  assert.equal(markdownDe('n', 'a.png', 'Diagrama'), '![Diagrama](../../adjuntos/n/a.png)');
  assert.equal(markdownDe('n', 'm.html', 'Mapa'), '[Mapa](../../adjuntos/n/m.html)');
});

test('valida tipo real, descripción y datos sensibles', () => {
  const base = { archivo: 'red.png', descripcion: 'Topología de la red', buffer: PNG };
  assert.deepEqual(validarAdjunto(base), []);
  assert.match(validarAdjunto({ ...base, buffer: HTML }).join(), /no corresponde a un \.png/);
  assert.match(validarAdjunto({ ...base, descripcion: 'x' }).join(), /descripción es obligatoria/);
  assert.match(validarAdjunto({ ...base, archivo: 'red.exe' }).join(), /Tipo no permitido/);
  assert.match(validarAdjunto({ ...base, buffer: Buffer.alloc(0) }).join(), /vacío/);

  const mapa = { archivo: 'mapa.html', descripcion: 'Mapa de sucursales', buffer: HTML };
  assert.deepEqual(validarAdjunto(mapa), []);
  const conToken = Buffer.from('<html><script>const api_key = "abc123def456ghi"</script></html>');
  assert.match(validarAdjunto({ ...mapa, buffer: conToken }).join(), /datos sensibles/);
  const conIp = Buffer.from('<html><body>gateway 192.168.0.1</body></html>');
  assert.match(validarAdjunto({ ...mapa, buffer: conIp }).join(), /IP interna/);
  assert.deepEqual(validarAdjunto({ ...mapa, buffer: conIp, interno: true }), []);
  assert.match(validarAdjunto({ ...mapa, buffer: Buffer.from([0xff, 0xfe, 0x00, 0x41]) }).join(), /no es texto UTF-8/);
});

function falsos() {
  const commits = [];
  const gitea = {
    async crearArchivos(datos) {
      if (commits.some((c) => c.archivos[0].archivo === datos.archivos[0].archivo)) {
        const e = new Error('Gitea 422: ya existe'); e.status = 422; throw e;
      }
      commits.push(datos);
      return { sha: 'abcdef1234567890' };
    },
  };
  const programados = [];
  const indexador = {
    notas: new Map([['red-sucursales', { id: 'red-sucursales', titulo: 'Red', interno: false, adjuntos: [{ archivo: 'viejo.png' }] }],
      ['secreta', { id: 'secreta', titulo: 'S', interno: true, adjuntos: [] }]]),
    programar: (m) => programados.push(m),
  };
  return { commits, programados, ad: new Adjuntos({ gitea, indexador }) };
}

const usuario = { id: 'agomez', nombre: 'Ana', email: 'b@x.local', permisos: ['lectura', 'escritura'] };

test('guarda el adjunto y su descripción en un solo commit', async () => {
  const { commits, programados, ad } = falsos();
  const r = await ad.guardar({ nota: 'red-sucursales', archivo: 'mapa.html', descripcion: ' Mapa de sucursales ', buffer: HTML, usuario });
  assert.equal(r.ruta, 'adjuntos/red-sucursales/mapa.html');
  assert.equal(r.markdown, '[Mapa de sucursales](../../adjuntos/red-sucursales/mapa.html)');
  const [c] = commits;
  assert.deepEqual(c.archivos.map((a) => a.archivo), ['adjuntos/red-sucursales/mapa.html', 'adjuntos/red-sucursales/mapa.html.json']);
  assert.equal(JSON.parse(c.archivos[1].contenido).autor, 'Ana');
  assert.equal(c.autor.name, 'Ana');
  assert.equal(programados.length, 1);
});

test('no pisa adjuntos, no ve notas ajenas y acepta notas recién propuestas', async () => {
  const { ad } = falsos();
  await assert.rejects(ad.guardar({ nota: 'red-sucursales', archivo: 'viejo.png', descripcion: 'Otra versión', buffer: PNG, usuario }), /ya tiene un adjunto/);
  await assert.rejects(ad.guardar({ nota: 'no-existe', archivo: 'a.png', descripcion: 'Algo', buffer: PNG, usuario }), /No existe la nota/);
  await assert.rejects(ad.guardar({ nota: 'secreta', archivo: 'a.png', descripcion: 'Algo', buffer: PNG, usuario: { ...usuario, nube: true } }), /No existe la nota/);
  ad.recordar('nota-nueva');
  const r = await ad.guardar({ nota: 'nota-nueva', archivo: 'a.png', descripcion: 'Diagrama nuevo', buffer: PNG, usuario });
  assert.equal(r.ruta, 'adjuntos/nota-nueva/a.png');
  await assert.rejects(ad.guardar({ nota: 'nota-nueva', archivo: 'a.png', descripcion: 'Otra vez', buffer: PNG, usuario }), /Ya existe/);
});

test('la URL de subida sirve una sola vez y vence', () => {
  const { ad } = falsos();
  const t = ad.ticket({ usuario, nota: 'red-sucursales', archivo: 'mapa.html', descripcion: 'Mapa' });
  assert.match(t, /^[\w-]{32}$/);
  assert.equal(ad.usarTicket(t).archivo, 'mapa.html');
  assert.equal(ad.usarTicket(t), null, 'segundo uso');
  const t2 = ad.ticket({ usuario, nota: 'red-sucursales', archivo: 'b.png', descripcion: 'B' });
  ad.tickets.get(t2).expira = Date.now() - 1;
  assert.equal(ad.usarTicket(t2), null, 'vencida');
  assert.equal(ad.usarTicket('inventado'), null);
});

test('render: imágenes adjuntas dentro de la nota, HTML aislado y mermaid', () => {
  const img = renderMarkdown('![Topología](../../adjuntos/red/topologia.png)');
  assert.match(img, /<img src="\/api\/adjuntos\/red\/topologia\.png" alt="Topología"/);
  const mapa = renderMarkdown('[Mapa de sucursales](../../adjuntos/red/mapa.html)');
  assert.match(mapa, /href="\/api\/adjuntos\/red\/mapa\.html"[^>]*data-embed="1"/);
  const csv = renderMarkdown('[Datos](adjuntos/red/datos.csv)');
  assert.match(csv, / download/);
  const externa = renderMarkdown('![x](https://ejemplo.com/a.png)');
  assert.ok(!externa.includes('<img'), 'las imágenes externas no se cargan');
  const merm = renderMarkdown('```mermaid\ngraph TD; A-->B<script>\n```');
  assert.match(merm, /<pre class="mermaid-fuente">graph TD; A--&gt;B&lt;script&gt;/);
  assert.match(renderMarkdown('```js\nconst a = 1;\n```'), /<code class="language-js">/);
});

test('grupo: campo explícito o prefijo del título', () => {
  assert.equal(grupoDe({ titulo: 'ERP — cierre de mes' }), 'ERP');
  assert.equal(grupoDe({ titulo: 'Guía: cómo conectarte' }), '');
  assert.equal(grupoDe({ titulo: 'ERP — algo', grupo: 'Contable' }), 'Contable');
  const md = `---\ntitulo: Algo\nresumen: Dato concreto\nfecha: 2026-12-07\nfuentes: [x]\nconfianza: alta\ntags: [a]\ngrupo: Contable\n---\n\n## Uno\n\nTexto.\n`;
  const v = validarNota(md);
  assert.deepEqual(v.errores, []);
  assert.equal(v.data.grupo, 'Contable');
  assert.match(serializarNota({ ...v.data, autor: 'x' }, v.cuerpo), /grupo: Contable/);
  const sin = validarNota(md.replace('grupo: Contable\n', ''));
  assert.ok(!serializarNota({ ...sin.data, autor: 'x' }, sin.cuerpo).includes('grupo'), 'sin grupo no se agrega el campo');
});

test('grupos.json manda, y las reemplazadas siguen a la que las reemplaza', () => {
  const nota = (id, grupo, reemplazadaPor = null, reemplaza = null) => [id, { id, grupo, reemplazadaPor, reemplaza }];
  const notas = new Map([
    nota('erp-arq', 'ERP / Contable'),
    nota('erp-roles-v2', 'ERP', null, 'erp-roles'),
    nota('erp-roles', 'ERP', 'erp-roles-v2'),
    nota('docker-a', 'Docker'),
    nota('docker-b', 'docker-01'),
    nota('suelta', ''),
    nota('vieja', 'Otra cosa', 'nueva'),
    nota('nueva', '', 'nueva-v3', 'vieja'),
    nota('nueva-v3', '', null, 'nueva'),
  ]);
  const avisos = [];
  aplicarGrupos(notas, {
    ERP: ['erp-arq', 'erp-roles-v2'],
    Docker: ['docker-a', 'docker-b', 'no-existe'],
    Repetido: ['docker-a'],
  }, (m) => avisos.push(m));
  const g = (id) => notas.get(id).grupo;
  assert.equal(g('erp-arq'), 'ERP');
  assert.equal(g('erp-roles'), 'ERP');
  assert.equal(g('docker-b'), 'Docker');
  assert.equal(g('docker-a'), 'Docker', 'queda en el primer grupo');
  assert.equal(g('suelta'), '');
  assert.equal(g('nueva'), 'Otra cosa', 'la que reemplaza sin grupo hereda el de la reemplazada');
  assert.equal(g('nueva-v3'), 'Otra cosa', 'también en cadenas');
  assert.equal(g('vieja'), 'Otra cosa');
  assert.ok(avisos.some((a) => a.includes('no-existe')));
  assert.ok(avisos.some((a) => a.includes('Repetido')));

  const otra = new Map([nota('x', 'Prefijo')]);
  aplicarGrupos(otra, ['mal'], () => {});
  assert.equal(otra.get('x').grupo, 'Prefijo', 'un grupos.json mal formado no rompe nada');
});

test('la IA ve los grupos: series vigentes y grupo en los resultados', () => {
  const n = (id, grupo, extra = {}) => [id, { id, grupo, estado: 'vigente', reemplazadaPor: null, interno: false, ...extra }];
  const notas = new Map([
    n('a', 'ERP'), n('b', 'ERP'), n('c', 'ERP', { reemplazadaPor: 'b' }),
    n('d', 'ERP', { interno: true }), n('e', 'Solo'), n('f', ''),
  ]);
  const s = gruposVigentes(notas, { nube: true });
  assert.deepEqual([...s.keys()], ['ERP'], 'un grupo de una sola nota no es serie');
  assert.deepEqual(s.get('ERP').map((x) => x.id), ['a', 'b'], 'sin reemplazadas ni internas para la nube');
  assert.equal(gruposVigentes(notas, {}).get('ERP').length, 3);
  const r = formatearResultados([{ nota: 'a', ref: 'a#x', seccion: 'X', resumen: 'R', estado: 'vigente', fecha: '2026-12-07', autor: 'B', grupo: 'ERP' }]);
  assert.match(r, /· grupo ERP/);
});

test('leer lista los adjuntos con su descripción', () => {
  assert.equal(listarAdjuntos({ adjuntos: [] }), '');
  const t = listarAdjuntos({ adjuntos: [{ archivo: 'mapa.html', tipo: 'html', tamano: 20480, descripcion: 'Mapa de sucursales' }] });
  assert.match(t, /- mapa\.html \(html, 20 KB\): Mapa de sucursales/);
});

test('la IA sabe que hay adjuntos, pero son para el usuario', () => {
  const n = { adjuntos: [
    { archivo: 'mapa.html', tipo: 'html', tamano: 20480, descripcion: 'Mapa de sucursales' },
    { archivo: 'rack.jpg', tipo: 'jpg', tamano: 900, descripcion: 'x'.repeat(100) },
  ] };
  assert.equal(lineaAdjuntos({ adjuntos: [] }), '');
  assert.equal(lineaAdjuntos(undefined), '');
  const l = lineaAdjuntos(n);
  assert.match(l, /^📎 2 adjuntos: mapa\.html \(Mapa de sucursales\); rack\.jpg \(x+…\)/);
  assert.match(l, /no para leer/);
  assert.ok(l.length < 300, 'descripciones largas recortadas');
  assert.match(listarAdjuntos(n), /pedí el link con adjunto/);
  const r = formatearResultados([{ nota: 'a', ref: 'a#x', seccion: 'X', resumen: 'R', estado: 'vigente', fecha: '2026-12-07', autor: 'B', adjuntos: l }]);
  assert.match(r, /^a: R .*\n {2}📎 2 adjuntos.*\n {2}\[a#x\] X$/);
});

test('descarga al disco: URL de un solo uso, separada de las de subida', () => {
  const { ad } = falsos();
  const t = ad.ticketDescarga({ usuario, nota: 'red-sucursales', archivo: 'viejo.png' });
  assert.equal(ad.usarTicket(t), null, 'un ticket de descarga no sirve para subir');
  const t2 = ad.ticketDescarga({ usuario, nota: 'red-sucursales', archivo: 'viejo.png' });
  assert.deepEqual({ ...ad.usarDescarga(t2), expira: 0 }, { usuario: 'Ana', nota: 'red-sucursales', archivo: 'viejo.png', expira: 0 });
  assert.equal(ad.usarDescarga(t2), null, 'se usa una sola vez');
  const t3 = ad.ticketDescarga({ usuario, nota: 'red-sucursales', archivo: 'viejo.png' });
  ad.descargas.get(t3).expira = Date.now() - 1;
  assert.equal(ad.usarDescarga(t3), null, 'vencido');
  const subida = ad.ticket({ usuario, nota: 'red-sucursales', archivo: 'a.png', descripcion: 'A' });
  assert.equal(ad.usarDescarga(subida), null, 'un ticket de subida no sirve para bajar');
});
