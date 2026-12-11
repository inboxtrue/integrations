'use strict';

// Writes the Make app's component sections into app/ from ../openapi.yaml and definition.js.

const fs = require('node:fs');
const path = require('node:path');

const YAML = require('yaml');

const definition = require('./definition');

const specPath = path.join(__dirname, '..', 'openapi.yaml');
const appDir = path.join(__dirname, 'app');

const acronyms = { id: 'ID', url: 'URL', mx: 'MX', smtp: 'SMTP' };

const label = (name) => {
  const words = name.split('_').map((word) => acronyms[word] || word);
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const refName = (ref) => ref.split('/').pop();

// Follows $ref and merges allOf; an anyOf stands for its first alternative, as Make fields have one shape.
const resolve = (schema, spec) => {
  if (schema.$ref) {
    return resolve(spec.components.schemas[refName(schema.$ref)], spec);
  }
  if (schema.allOf) {
    const parts = schema.allOf.map((part) => resolve(part, spec));
    return {
      type: 'object',
      required: parts.flatMap((part) => part.required || []),
      properties: Object.assign({}, ...parts.map((part) => part.properties || {})),
    };
  }
  if (schema.anyOf) {
    return resolve(schema.anyOf[0], spec);
  }
  return schema;
};

const scalarType = (schema, input) => {
  switch (schema.type) {
    case 'boolean':
      return 'boolean';
    case 'number':
      return 'number';
    case 'integer':
      return schema.minimum >= 0 ? 'uinteger' : 'integer';
    case 'string':
      if (input && schema.enum) {
        return 'select';
      }
      if (schema.format === 'date-time') {
        return 'date';
      }
      return schema.format === 'uri' ? 'url' : 'text';
    default:
      return 'any';
  }
};

// A Make parameter (input) or interface field (output) for a JSON schema.
const field = (name, rawSchema, spec, { input = false, required = false } = {}) => {
  const schema = resolve(rawSchema, spec);
  const result = name === undefined ? {} : { name, label: label(name) };
  if (schema.type === 'array') {
    const items = field(undefined, schema.items || {}, spec, { input });
    result.type = 'array';
    result.spec = items.type === 'collection' ? items.spec : items;
  } else if (schema.type === 'object' || schema.properties) {
    result.type = 'collection';
    result.spec = objectFields(schema, spec, { input });
  } else {
    result.type = scalarType(schema, input);
  }
  if (!input) {
    return result;
  }
  if (required) {
    result.required = true;
  }
  if (result.type === 'select') {
    result.options = schema.enum.map((value) => ({ label: value, value }));
  }
  if (schema.default !== undefined) {
    result.default = schema.default;
  }
  const validate = {};
  if (schema.minimum !== undefined) {
    validate.min = schema.minimum;
  }
  if (schema.maximum !== undefined) {
    validate.max = schema.maximum;
  }
  if (schema.maxLength !== undefined) {
    validate.max = schema.maxLength;
  }
  if (Object.keys(validate).length) {
    result.validate = validate;
  }
  if (rawSchema.description || schema.description) {
    result.help = (rawSchema.description || schema.description).trim().replace(/\s*\n\s*/g, ' ');
  }
  return result;
};

const objectFields = (schema, spec, options) => {
  const required = new Set(schema.required || []);
  return Object.entries(schema.properties || {}).map(([name, property]) =>
    field(name, property, spec, { ...options, required: required.has(name) }),
  );
};

const sampleUuid = '0b6f2c1e-4d3a-4f8e-9c2b-7a5d1e3f6b90';

const sample = (rawSchema, spec) => {
  const schema = resolve(rawSchema, spec);
  if (schema.example !== undefined) {
    return schema.example;
  }
  if (schema.enum) {
    return schema.enum[0];
  }
  switch (schema.type) {
    case 'array': {
      const item = sample(schema.items || {}, spec);
      return item === '' ? [] : [item];
    }
    case 'boolean':
      return false;
    case 'integer':
    case 'number':
      return 0;
    case 'string':
      if (schema.format === 'date-time') {
        return '2026-01-15T09:30:00+00:00';
      }
      if (schema.format === 'uuid') {
        return sampleUuid;
      }
      return schema.format === 'uri' ? 'https://example.com/' : '';
    default:
      return Object.fromEntries(
        Object.entries(schema.properties || {}).map(([name, property]) => [name, sample(property, spec)]),
      );
  }
};

const findOperation = (spec, operationId) => {
  for (const [route, item] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (operation.operationId === operationId) {
        return { route, method, operation };
      }
    }
  }
  throw new Error(`openapi.yaml has no operation ${operationId}`);
};

const jsonBody = (operation, spec) => {
  const content = operation.requestBody && operation.requestBody.content['application/json'];
  return content ? resolve(content.schema, spec) : undefined;
};

const successSchema = (operation) => {
  const status = Object.keys(operation.responses).find((code) => code.startsWith('2'));
  return operation.responses[status].content['application/json'].schema;
};

// Header parameters such as Idempotency-Key are left out: Make has no per-run value that would make them useful.
// A query parameter the JSON body repeats is asked for once, in the body.
const operationInputs = (operation, spec, mod) => {
  const body = jsonBody(operation, spec);
  const bodyNames = new Set(Object.keys((body && body.properties) || {}));
  const skipped = new Set(mod.pagingParameters || []);
  const parameters = (operation.parameters || []).filter(
    (p) => (p.in === 'path' || p.in === 'query') && !skipped.has(p.name) && !(p.in === 'query' && bodyNames.has(p.name)),
  );
  return { body, parameters };
};

const omitExpression = (names) =>
  names.length ? `{{omit(parameters, ${names.map((name) => `'${name}'`).join(', ')})}}` : '{{parameters}}';

const moduleSections = (mod, spec) => {
  const { route, method, operation } = findOperation(spec, mod.operationId);
  const { body, parameters } = operationInputs(operation, spec, mod);
  const pathFrom = mod.pathFrom || 'parameters';
  const api = { url: route.replace(/\{(\w+)\}/g, `{{${pathFrom}.$1}}`), method: method.toUpperCase() };
  const response = successSchema(operation);
  const sections = { description: mod.description || operation.summary };
  if (mod.type === 'instantTrigger') {
    api.response = { output: '{{body}}' };
    return {
      ...sections,
      api,
      parameters: [],
      interface: objectFields(resolve(response, spec), spec),
      samples: sample(response, spec),
    };
  }
  const overrides = mod.fields || {};
  const expect = [
    ...parameters.map((p) => field(p.name, { ...p.schema, description: p.description }, spec, { input: true, required: p.required })),
    ...(body ? objectFields(body, spec, { input: true }) : []),
  ].map((f) => ({ ...f, ...overrides[f.name] }));
  if (mod.limit) {
    expect.push(mod.limit);
  }
  const names = expect.map((f) => f.name);
  const pathNames = parameters.filter((p) => p.in === 'path').map((p) => p.name);
  const queryNames = parameters.filter((p) => p.in === 'query').map((p) => p.name);
  if (queryNames.length || mod.qs) {
    const query = omitExpression(names.filter((name) => !queryNames.includes(name)));
    if (!mod.qs) {
      api.qs = query;
    } else {
      api.qs = queryNames.length ? { ...mod.qs, '{{...}}': query } : mod.qs;
    }
  }
  if (body) {
    api.body = omitExpression(names.filter((name) => pathNames.includes(name) || queryNames.includes(name)));
  }
  let item = resolve(response, spec);
  if (mod.type === 'search') {
    item = resolve(item.properties[mod.iterate].items, spec);
    api.response = { iterate: `{{body.${mod.iterate}}}`, output: '{{item}}', limit: '{{parameters.limit}}' };
    api.pagination = mod.pagination;
  } else {
    api.response = { output: '{{body}}' };
  }
  return { ...sections, api, parameters: [], expect, interface: objectFields(item, spec), samples: sample(item, spec) };
};

// Every component of the app, as the files they are written to.
const buildApp = (spec) => {
  const apiUrl = spec.servers[0].url;
  const connection = definition.connection(apiUrl);
  const { webhook } = definition;
  const files = {
    'base.json': definition.base(apiUrl),
    [`connections/${connection.name}/api.json`]: connection.api,
    [`connections/${connection.name}/parameters.json`]: connection.parameters,
  };
  for (const section of ['api', 'parameters', 'attach', 'detach']) {
    files[`webhooks/${webhook.name}/${section}.json`] = webhook[section];
  }
  const manifest = {
    app: definition.app,
    connections: [{ name: connection.name, label: connection.label, type: connection.type }],
    webhooks: [{ name: webhook.name, label: webhook.label, type: webhook.type, connection: webhook.connection }],
    modules: [],
  };
  const universal = definition.universalModule;
  const built = [
    ...definition.modules.map((mod) => ({ mod, sections: moduleSections(mod, spec) })),
    { mod: universal, sections: { ...universal, parameters: [], samples: {} } },
  ];
  for (const { mod, sections } of built) {
    manifest.modules.push({
      name: mod.name,
      label: mod.label,
      description: sections.description,
      typeId: definition.moduleTypes[mod.type],
      connection: connection.name,
      ...(mod.webhook ? { webhook: mod.webhook } : {}),
      ...(mod.crud ? { crud: mod.crud } : {}),
    });
    for (const section of ['api', 'parameters', 'expect', 'interface', 'samples']) {
      if (sections[section] !== undefined) {
        files[`modules/${mod.name}/${section}.json`] = sections[section];
      }
    }
  }
  files['app.json'] = manifest;
  return Object.fromEntries(
    Object.entries(files).map(([file, content]) => [file, `${JSON.stringify(content, null, 2)}\n`]),
  );
};

const loadSpec = () => YAML.parse(fs.readFileSync(specPath, 'utf8'));

const writeApp = (files) => {
  fs.rmSync(appDir, { recursive: true, force: true });
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(appDir, file)), { recursive: true });
    fs.writeFileSync(path.join(appDir, file), text);
  }
};

if (require.main === module) {
  writeApp(buildApp(loadSpec()));
}

module.exports = { appDir, buildApp, findOperation, loadSpec };
