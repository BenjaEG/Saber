import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Gitea } from '../src/gitea.js';

test('los links que devuelve Gitea salen con la URL pública', () => {
  const g = new Gitea({ url: 'http://gitea:3000', token: 'x', repo: 'saber-admin/kb', publico: 'http://saber.ejemplo.local:3000/' });
  assert.equal(g.urlPublica('http://gitea:3000/saber-admin/kb/issues/1'), 'http://saber.ejemplo.local:3000/saber-admin/kb/issues/1');
  assert.equal(g.urlPublica('http://gitea:3000/saber-admin/kb/src/branch/main/a%20b.md#L2'), 'http://saber.ejemplo.local:3000/saber-admin/kb/src/branch/main/a%20b.md#L2');
  assert.equal(g.urlPublica(undefined), '');
  assert.equal(new Gitea({ url: 'http://gitea:3000', token: 'x', repo: 'r' }).urlPublica('http://gitea:3000/r'), 'http://gitea:3000/r');
});
