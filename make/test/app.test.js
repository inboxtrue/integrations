'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');

const definition = require('../definition');
const { appDir, buildApp, loadSpec } = require('../generate');

const spec = loadSpec();
const built = buildApp(spec);

const committedFiles = (dir, prefix = '') =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const name = path.posix.join(prefix, entry.name);
    return entry.isDirectory() ? committedFiles(path.join(dir, entry.name), name) : [name];
  });

const parsed = (file) => JSON.parse(built[file]);

describe('generated app', () => {
  it('matches what generate.js builds from ../openapi.yaml', () => {
    const committed = Object.fromEntries(
      committedFiles(appDir).map((file) => [file, fs.readFileSync(path.join(appDir, file), 'utf8')]),
    );
    assert.deepEqual(Object.keys(committed).sort(), Object.keys(built).sort(), 'run npm run generate');
    for (const [file, text] of Object.entries(built)) {
      assert.equal(committed[file], text, `${file} is stale; run npm run generate`);
    }
  });

  it('gives every operation in the spec a module, or excludes it on purpose', () => {
    const operations = Object.values(spec.paths).flatMap((item) => Object.values(item).map((op) => op.operationId));
    const covered = [...definition.modules.map((mod) => mod.operationId), ...definition.excludedOperations];
    assert.deepEqual([...new Set(covered)].sort(), [...operations].sort());
  });

  it('asks for every parameter a module sends', () => {
    for (const mod of parsed('app.json').modules) {
      const api = built[`modules/${mod.name}/api.json`];
      const expect = built[`modules/${mod.name}/expect.json`];
      const fields = new Set(expect ? JSON.parse(expect).map((field) => field.name) : []);
      const referenced = [
        ...[...api.matchAll(/parameters\.(\w+)/g)].map((match) => match[1]),
        ...[...api.matchAll(/omit\(parameters, ([^)]*)\)/g)].flatMap((match) =>
          [...match[1].matchAll(/'(\w+)'/g)].map((name) => name[1]),
        ),
      ];
      for (const name of referenced) {
        assert.ok(fields.has(name), `${mod.name} sends parameters.${name} but doesn't ask for it`);
      }
    }
  });

  it('detaches the subscription attach saved', () => {
    const { webhook } = definition;
    const saved = Object.keys(parsed(`webhooks/${webhook.name}/attach.json`).response.data);
    const used = [...built[`webhooks/${webhook.name}/detach.json`].matchAll(/webhook\.(\w+)/g)].map((m) => m[1]);
    assert.ok(used.length);
    for (const name of used) {
      assert.ok(saved.includes(name), `detach reads webhook.${name}, which attach doesn't save`);
    }
  });
});
