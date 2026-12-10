'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { afterEach, describe, it } = require('node:test');

const nock = require('nock');
const YAML = require('yaml');
const zapier = require('zapier-platform-core');

const App = require('./index');

const appTester = zapier.createAppTester(App);
const api = 'https://api.inboxtrue.com';
const authData = { api_key: 'k'.repeat(64) };
const authorized = { reqheaders: { authorization: `Bearer ${authData.api_key}` } };

afterEach(() => {
  assert.ok(nock.isDone(), `unused mocks: ${nock.pendingMocks()}`);
  nock.cleanAll();
});

describe('authentication', () => {
  it('marks the connection expired when the key is revoked, even where a lookup tolerates errors', async () => {
    nock(api).get('/v1/email/validate/bulk/o1').reply(401, { msg: 'Unknown API key.' });
    const error = await appTester(App.searches.find_bulk_order.operation.perform, {
      authData,
      inputData: { order_id: 'o1' },
    }).catch((e) => e);
    assert.equal(error.name, 'ExpiredAuthError');
  });
});

describe('validate_email', () => {
  it('passes the email and a timeout Zapier can wait for', async () => {
    nock(api, authorized)
      .get('/v1/email/validate')
      .query({ email: 'a+b@example.com', timeout: '25' })
      .reply(200, { email: 'a+b@example.com', validity: 'valid' });
    const result = await appTester(App.creates.validate_email.operation.perform, {
      authData,
      inputData: { email: 'a+b@example.com' },
    });
    assert.equal(result.validity, 'valid');
  });

  it('surfaces the API message on 402', async () => {
    nock(api).get('/v1/email/validate').query(true).reply(402, { msg: 'Missing credits.' });
    await assert.rejects(
      appTester(App.creates.validate_email.operation.perform, { authData, inputData: { email: 'a@example.com' } }),
      /Missing credits\./,
    );
  });
});

describe('create_bulk_order', () => {
  const perform = App.creates.create_bulk_order.operation.perform;

  it('splits pasted text and mapped lists into one email list', async () => {
    nock(api, authorized)
      .post('/v1/email/validate/bulk', { emails: ['a@example.com', 'b@example.com', 'c@example.com'] })
      .reply(200, { order_id: 'o1', email_count: 3, status: 'processing' });
    const result = await appTester(perform, {
      authData,
      inputData: { emails: ['a@example.com\nb@example.com', ' c@example.com '] },
    });
    assert.deepEqual(result, { id: 'o1', order_id: 'o1', email_count: 3, status: 'processing' });
  });

  it('accepts a single mapped address passed as a string', async () => {
    nock(api, authorized)
      .post('/v1/email/validate/bulk', { emails: ['a@example.com'] })
      .reply(200, { order_id: 'o1', email_count: 1, status: 'processing' });
    const result = await appTester(perform, { authData, inputData: { emails: 'a@example.com' } });
    assert.equal(result.email_count, 1);
  });
});

describe('find_bulk_order', () => {
  const perform = App.searches.find_bulk_order.operation.perform;

  it('returns the order', async () => {
    nock(api, authorized).get('/v1/email/validate/bulk/o1').reply(200, { order_id: 'o1', status: 'processing' });
    const result = await appTester(perform, { authData, inputData: { order_id: 'o1' } });
    assert.deepEqual(result, [{ id: 'o1', order_id: 'o1', status: 'processing' }]);
  });

  it('finds nothing for a malformed id', async () => {
    nock(api).get('/v1/email/validate/bulk/nope').reply(400, { msg: 'Invalid order_id.' });
    assert.deepEqual(await appTester(perform, { authData, inputData: { order_id: 'nope' } }), []);
  });
});

describe('find_bulk_results', () => {
  const perform = App.searches.find_bulk_results.operation.perform;

  it('returns the first page of results as line items', async () => {
    nock(api, authorized)
      .get('/v1/email/validate/bulk/o1/results')
      .query({ limit: '500' })
      .reply(200, {
        order_id: 'o1',
        results: [{ email: 'a@example.com', validity: 'valid' }],
        has_more: true,
        next_cursor: 'c',
        next_url: `${api}/v1/email/validate/bulk/o1/results?limit=500&cursor=c`,
      });
    const result = await appTester(perform, { authData, inputData: { order_id: 'o1' } });
    assert.deepEqual(result, [
      { id: 'o1', order_id: 'o1', has_more: true, results: [{ email: 'a@example.com', validity: 'valid' }] },
    ]);
  });

  it('finds nothing while the order is still processing', async () => {
    nock(api).get('/v1/email/validate/bulk/o1/results').query(true).reply(409, { msg: 'Order is not delivered yet.' });
    assert.deepEqual(await appTester(perform, { authData, inputData: { order_id: 'o1' } }), []);
  });
});

describe('bulk_order_delivered', () => {
  const trigger = App.triggers.bulk_order_delivered.operation;
  // The example secret from the API spec; signatures computed independently with Python's hmac.
  const subscribeData = { id: 'w1', secret: 'BwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSY=' };
  const timestamp = 1781620321;
  const delivered = {
    id: 'd1',
    signature: 'v1,O2FVJhj7r5WpxcHRfgckBcapmwEcEpbaVAZdUO+MF3g=',
    content:
      '{"id":"d1","type":"email.bulk.validated","timestamp":"2026-06-16T14:32:01+00:00","data":{"order_id":"o1","email_count":2,"status":"delivered","validities":{"valid":1,"invalid":1}}}',
  };
  const verify = {
    id: 'd2',
    signature: 'v1,NV+M2nKYcEOWWbmabBu8yYvt9zqbvY+qRcdaQt/1PZU=',
    content: '{"id":"d2","type":"webhook.verify","timestamp":"2026-06-16T14:32:01+00:00","data":{"challenge":"c1"}}',
  };
  const received = (event, overrides = {}) => ({
    authData,
    subscribeData,
    cleanedRequest: JSON.parse(event.content),
    rawRequest: {
      headers: {
        'Http-Webhook-Id': event.id,
        'Http-Webhook-Timestamp': String(timestamp),
        'Http-Webhook-Signature': `v1,bm90IGl0 ${event.signature}`,
        ...overrides,
      },
      content: event.content,
    },
  });

  it('subscribes the Zap url and keeps the subscription id and secret', async () => {
    nock(api, authorized)
      .post('/v1/webhooks', { url: 'https://hooks.zapier.com/1' })
      .reply(200, { webhook: { id: 'w1', status: 'pending' }, secret: subscribeData.secret });
    const result = await appTester(trigger.performSubscribe, { authData, targetUrl: 'https://hooks.zapier.com/1' });
    assert.deepEqual(result, subscribeData);
  });

  it('unsubscribes, tolerating a subscription that is already gone', async () => {
    nock(api, authorized).delete('/v1/webhooks/w1').reply(404, { msg: 'Webhook not found.' });
    assert.deepEqual(await appTester(trigger.performUnsubscribe, { authData, subscribeData }), {});
  });

  it('turns a delivered order into a Zap run', async () => {
    const result = await appTester(trigger.perform, received(delivered));
    assert.deepEqual(result, [
      { id: 'o1', order_id: 'o1', email_count: 2, status: 'delivered', validities: { valid: 1, invalid: 1 } },
    ]);
  });

  it('answers the verification challenge through the API without running the Zap', async () => {
    nock(api, authorized).post('/v1/webhooks/w1/verify', { challenge: 'c1' }).reply(200, { webhook: { id: 'w1' } });
    assert.deepEqual(await appTester(trigger.perform, received(verify)), []);
  });

  it('rejects a body that does not match its signature', async () => {
    const forged = { ...delivered, content: delivered.content.replace('"email_count":2', '"email_count":3') };
    await assert.rejects(appTester(trigger.perform, received(forged)), /not signed by InboxTrue/);
  });
});

describe('fields match the API spec', () => {
  const spec = YAML.parse(fs.readFileSync(path.join(__dirname, '..', 'openapi.yaml'), 'utf8'));

  const resolve = (schema) => (schema.$ref ? resolve(spec.components.schemas[schema.$ref.split('/').pop()]) : schema);
  const properties = (schema) => {
    const resolved = resolve(schema);
    return Object.assign(
      {},
      ...[...(resolved.allOf || []), ...(resolved.anyOf || [])].map(properties),
      resolved.properties || {},
    );
  };
  const hasField = (schema, key) => {
    let current = schema;
    for (const part of key.split(/\[\]|__/)) {
      current = properties(current)[part];
      if (!current) {
        return false;
      }
      current = resolve(current).items || current;
    }
    return true;
  };
  const response = (operationId) => {
    const operation = Object.values(spec.paths)
      .flatMap((methods) => Object.values(methods))
      .find((candidate) => candidate.operationId === operationId);
    return operation.responses['200'].content['application/json'].schema;
  };

  const cases = [
    [App.creates.validate_email, response('validateEmail')],
    [App.creates.create_bulk_order, response('createBulkOrder')],
    [App.searches.find_bulk_order, response('getBulkOrder')],
    [App.searches.find_bulk_results, response('listBulkOrderResults')],
    [App.triggers.bulk_order_delivered, properties({ $ref: '#/components/schemas/WebhookPayload' }).data],
  ];
  for (const [definition, schema] of cases) {
    it(definition.key, () => {
      const { sample, outputFields } = definition.operation;
      // `id` is the key Zapier deduplicates on, not an API field.
      const keys = [...Object.keys(sample), ...outputFields.map((field) => field.key)].filter((key) => key !== 'id');
      assert.deepEqual(keys.filter((key) => !hasField(schema, key)), []);
    });
  }
});
