import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Usuarios, hashToken } from '../src/usuarios.js';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'saber-')), 'tokens.json');
const silencio = () => {};

test('convierte el formato viejo, hashea los tokens y suma admins iniciales', () => {
  const archivo = tmp();
  fs.writeFileSync(archivo, JSON.stringify({
    tokviejo1: { nombre: 'agomez', permisos: ['lectura', 'escritura'], nube: false },
    tokviejo2: { nombre: 'Compañero', permisos: ['lectura'], nube: true },
  }));
  const us = new Usuarios({ archivo, adminsIniciales: ['agomez'], log: silencio });

  const b = us.porToken('tokviejo1');
  assert.equal(b.id, 'agomez');
  assert.deepEqual(b.permisos, ['lectura', 'escritura', 'admin']);
  assert.equal(b.hash, undefined, 'el hash no sale del módulo');
  assert.equal(us.porToken('tokviejo2').id, 'companero');
  assert.equal(us.porToken('tokviejo2').nube, true);

  const guardado = JSON.parse(fs.readFileSync(archivo, 'utf8'));
  assert.equal(guardado.version, 2);
  assert.ok(!fs.readFileSync(archivo, 'utf8').includes('tokviejo1'), 'el token en claro desapareció del archivo');
  assert.equal(guardado.usuarios[0].hash, hashToken('tokviejo1'));
});

test('alta sin token, generar, regenerar, revocar y quitar', () => {
  const us = new Usuarios({ archivo: tmp(), log: silencio });
  const alta = us.crear({ id: 'jperez', nombre: 'jperez', permisos: ['lectura', 'escritura'] });
  assert.equal(alta.token, null);
  assert.equal(alta.usuario.tieneToken, false);

  const token = us.regenerar('jperez');
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(us.porToken(token).id, 'jperez');
  assert.equal(us.obtener('jperez').tieneToken, true);

  const nuevo = us.regenerar('jperez');
  assert.equal(us.porToken(token), null, 'el token viejo ya no sirve');
  assert.equal(us.porToken(nuevo).id, 'jperez');

  us.revocar('jperez');
  assert.equal(us.porToken(nuevo), null);
  assert.equal(us.obtener('jperez').tieneToken, false);

  us.quitar('jperez');
  assert.deepEqual(us.lista(), []);
});

test('el primer ingreso completa nombre y email, sin pisar lo cargado', () => {
  const us = new Usuarios({ archivo: tmp(), log: silencio });
  us.crear({ id: 'ana', nombre: 'ana', permisos: ['lectura'] });
  us.crear({ id: 'beto', nombre: 'Beto Puesto a Mano', email: 'beto@a.local', permisos: ['lectura'] });
  const a = us.registrarIngreso('ana', { nombre: 'Ana Pérez', email: 'ana@ejemplo.local' });
  assert.equal(a.nombre, 'Ana Pérez');
  assert.equal(a.email, 'ana@ejemplo.local');
  assert.ok(a.ultimoIngreso);
  const b = us.registrarIngreso('beto', { nombre: 'Roberto', email: 'roberto@x.local' });
  assert.equal(b.nombre, 'Beto Puesto a Mano');
  assert.equal(b.email, 'beto@a.local');
});

test('renombrar el usuario del dominio conserva el token y los datos', () => {
  const us = new Usuarios({ archivo: tmp(), log: silencio });
  const { token } = us.crear({ id: 'companero', nombre: 'Martín', permisos: ['lectura'] }, { conToken: true });
  us.crear({ id: 'otro', nombre: 'Otro', permisos: ['lectura'] });
  const r = us.renombrar('companero', ' JPerez ');
  assert.equal(r.id, 'jperez');
  assert.equal(us.porToken(token).id, 'jperez');
  assert.equal(us.obtener('companero'), null);
  assert.equal(us.obtener('jperez').nombre, 'Martín');
  assert.throws(() => us.renombrar('jperez', 'otro'), /Ya existe/);
  assert.throws(() => us.renombrar('jperez', 'con espacio'), /Usuario inválido/);
});

test('validaciones', () => {
  const us = new Usuarios({ archivo: tmp(), log: silencio });
  assert.throws(() => us.crear({ id: 'Con Espacio', nombre: 'x', permisos: ['lectura'] }), /Usuario inválido/);
  assert.throws(() => us.crear({ id: 'ok', nombre: '', permisos: ['lectura'] }), /nombre/);
  assert.throws(() => us.crear({ id: 'ok', nombre: 'x', permisos: [] }), /permiso/);
  assert.throws(() => us.crear({ id: 'ok', nombre: 'x', permisos: ['root'] }), /Permisos válidos/);
  assert.throws(() => us.crear({ id: 'ok', nombre: 'x', email: 'mal', permisos: ['lectura'] }), /Email/);
  us.crear({ id: 'ok', nombre: 'x', permisos: ['lectura'] });
  assert.throws(() => us.crear({ id: 'ok', nombre: 'y', permisos: ['lectura'] }), /Ya existe/);
});

test('relee el archivo si cambia por fuera', () => {
  const archivo = tmp();
  const a = new Usuarios({ archivo, log: silencio });
  const b = new Usuarios({ archivo, log: silencio });
  const { token } = a.crear({ id: 'ana', nombre: 'Ana', permisos: ['lectura'] }, { conToken: true });
  assert.equal(b.porToken(token).id, 'ana');
});
