import { test } from 'node:test';
import assert from 'node:assert/strict';
import matter from 'gray-matter';
import { slug, partirSecciones, validarNota, detectarSensibles, serializarNota } from '../src/notas.js';

const NOTA = `---
titulo: Retención de backups en PBS
resumen: 7 diarios, 4 semanales y 6 mensuales en el datastore principal
autor: alguien
fecha: 2026-12-07
fuentes: [https://pbs.proxmox.com/docs/]
confianza: alta
estado: vigente
reemplaza:
interno: false
tags: [backup, PBS]
---

## Política actual

Se guardan 7 diarios.

## Cómo se verifica

\`\`\`bash
## esto no es un encabezado
proxmox-backup-client list
\`\`\`
`;

test('slug saca tildes y símbolos', () => {
  assert.equal(slug('Cómo se verifica?'), 'como-se-verifica');
  assert.equal(slug('Política actual'), 'politica-actual');
  assert.equal(slug('¿¿??'), 'seccion');
});

test('partirSecciones ignora ## dentro de código y numera repetidas', () => {
  const s = partirSecciones(matter(NOTA).content);
  assert.deepEqual(s.map((x) => x.slug), ['politica-actual', 'como-se-verifica']);
  assert.match(s[1].contenido, /## esto no es un encabezado/);
  const rep = partirSecciones('## A\nuno\n## A\ndos\n## Vacía\n');
  assert.deepEqual(rep.map((x) => x.slug), ['a', 'a-2']);
});

test('validarNota acepta la plantilla bien llenada', () => {
  const v = validarNota(NOTA);
  assert.deepEqual(v.errores, []);
  assert.equal(v.data.fecha, '2026-12-07');
  assert.deepEqual(v.data.tags, ['backup', 'pbs']);
  assert.equal(v.data.reemplaza, null);
});

test('validarNota marca campos faltantes', () => {
  const v = validarNota('---\ntitulo: x\n---\n\ntexto');
  const todo = v.errores.join(' | ');
  for (const campo of ['resumen', 'fecha', 'fuentes', 'confianza', 'tags', 'sección']) assert.match(todo, new RegExp(campo));
});

test('validarNota exige estado vigente y resumen de una línea', () => {
  const v = validarNota(NOTA.replace('estado: vigente', 'estado: reemplazada').replace(/resumen: .*/, 'resumen: |\n  uno\n  dos'));
  assert.ok(v.errores.some((e) => /vigente/.test(e)));
  assert.ok(v.errores.some((e) => /una sola línea/.test(e)));
});

test('detectarSensibles atrapa credenciales', () => {
  const casos = [
    'password: Hunter2!',
    'contraseña = S3creta2026',
    'La contraseña es Prueba123',
    'token: 9f8e7d6c5b4a3f2e1d0c',
    'mysql://root:clave@db/x',
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'AKIAABCDEFGHIJKLMNOP',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'CUIT 30-71234567-9',
  ];
  for (const c of casos) assert.ok(detectarSensibles(c).length, `no detectó: ${c}`);
});

test('detectarSensibles no da falsos positivos comunes', () => {
  const casos = [
    'El token necesita alcance: write:repository',
    'Cambiar la contraseña del usuario desde la consola de AD',
    'Punto clave: usar snapshot',
    'Versión 1.34.0 de Meilisearch',
  ];
  for (const c of casos) assert.deepEqual(detectarSensibles(c), [], `falso positivo: ${c}`);
});

test('IPs internas solo con interno: true', () => {
  assert.ok(detectarSensibles('el servidor está en 192.168.1.20').length);
  assert.deepEqual(detectarSensibles('el servidor está en 192.168.1.20', { interno: true }), []);
  assert.ok(validarNota(NOTA.replace('Se guardan 7 diarios.', 'Datastore en 10.0.0.5')).errores.some((e) => /IP interna/.test(e)));
});

test('serializarNota ordena el frontmatter y se vuelve a leer igual', () => {
  const v = validarNota(NOTA);
  const md = serializarNota({ ...v.data, autor: 'agomez' }, v.cuerpo);
  assert.match(md, /^---\ntitulo: /);
  const otra = validarNota(md);
  assert.deepEqual(otra.errores, []);
  assert.equal(matter(md).data.autor, 'agomez');
  assert.equal(otra.data.fecha, '2026-12-07');
});
