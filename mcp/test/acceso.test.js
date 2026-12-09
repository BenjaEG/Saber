import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashClave, verificarClave, AdminLocal } from '../src/adminLocal.js';
import { normalizarUsuarioLdap, Ldap } from '../src/ldap.js';

test('hash scrypt: verifica la correcta y rechaza las demás', () => {
  const h = hashClave('una-clave-de-prueba-larga');
  assert.match(h, /^scrypt:16384:8:1:[\w-]+:[\w-]+$/);
  assert.ok(!h.includes('$'), 'sin $ para no chocar con la interpolación de docker compose');
  assert.equal(verificarClave('una-clave-de-prueba-larga', h), true);
  assert.equal(verificarClave('otra', h), false);
  assert.equal(verificarClave('', h), false);
  assert.equal(verificarClave('x', 'basura'), false);
  assert.notEqual(hashClave('igual'), hashClave('igual'), 'sal distinta en cada hash');
});

test('admin local: usuario sin distinguir mayúsculas, sin archivo no entra nadie', () => {
  const archivo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'saber-')), 'admin-local.json');
  const a = new AdminLocal({ archivo, usuario: 'saber-admin' });
  assert.equal(a.configurado, false);
  assert.equal(a.verificar('saber-admin', 'lo-que-sea'), false);
  a.guardar('clave-de-prueba-123');
  assert.equal(a.configurado, true);
  assert.equal(a.verificar('Saber-Admin', 'clave-de-prueba-123'), true);
  assert.equal(a.verificar('otro', 'clave-de-prueba-123'), false);
  assert.equal(a.verificar('saber-admin', ''), false);
  assert.ok(!fs.readFileSync(archivo, 'utf8').includes('clave-de-prueba-123'));
  assert.equal(fs.statSync(archivo).mode & 0o777, 0o600);
});

test('normaliza las formas de escribir el usuario del dominio', () => {
  assert.equal(normalizarUsuarioLdap('AGomez'), 'agomez');
  assert.equal(normalizarUsuarioLdap('EJEMPLO\\agomez'), 'agomez');
  assert.equal(normalizarUsuarioLdap('agomez@ejemplo.local'), 'agomez');
  assert.equal(normalizarUsuarioLdap('  jperez '), 'jperez');
});

test('LDAP: nunca intenta una contraseña vacía (sería un bind anónimo)', async () => {
  const l = new Ldap({ urls: ['ldaps://no-existe.invalid:636'], dominio: 'x.local', baseDn: 'DC=x,DC=local', log: () => {} });
  assert.equal(await l.autenticar('alguien', ''), null);
  assert.equal(await l.autenticar('', 'algo'), null);
  assert.equal(new Ldap({}).configurado, false);
});
