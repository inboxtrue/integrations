'use strict';

const crypto = require('node:crypto');

// Overridable with `zapier env:set` so a version can be pointed at a dev box.
const apiUrl = () => (process.env.INBOXTRUE_API_URL || 'https://api.inboxtrue.com').replace(/\/$/, '');

// Zapier gives up on an action after about 30 seconds, below the API's 60 second default.
const validateTimeoutSeconds = 25;
// Line items get unwieldy past a few hundred rows; larger orders should be downloaded instead.
const maxResults = 500;

const addAuthHeader = (request, z, bundle) => {
  if (bundle.authData && bundle.authData.api_key) {
    request.headers.Authorization = `Bearer ${bundle.authData.api_key}`;
  }
  return request;
};

const errorMessage = (response) => {
  try {
    const body = JSON.parse(response.content);
    return body.msg || body.error_description || response.content;
  } catch (e) {
    return response.content;
  }
};

const handleErrors = (response, z) => {
  // Checked before skipThrowForStatus so lookups that handle 404 themselves still expire a revoked key.
  if (response.status === 401) {
    throw new z.errors.ExpiredAuthError(`InboxTrue rejected the API key: ${errorMessage(response)}`);
  }
  if (response.status < 400 || response.skipThrowForStatus) {
    return response;
  }
  throw new z.errors.Error(errorMessage(response), `HTTP${response.status}`, response.status);
};

// Orders and results the API doesn't have (yet) are an empty search, not an error.
const getOrMissing = async (z, url, params) => {
  const response = await z.request({ url, params, skipThrowForStatus: true });
  if ([400, 404, 409].includes(response.status)) {
    return null;
  }
  response.throwForStatus();
  return response.data;
};

const orderUrl = (orderId) => `${apiUrl()}/v1/email/validate/bulk/${encodeURIComponent(orderId)}`;

const header = (headers, name) => {
  // Zapier prefixes forwarded request headers with `Http-`.
  const wanted = [name, `http-${name}`];
  const key = Object.keys(headers || {}).find((k) => wanted.includes(k.toLowerCase()));
  return key === undefined ? undefined : headers[key];
};

// https://www.standardwebhooks.com: HMAC-SHA256 of `${id}.${timestamp}.${body}`, sent as space separated `v1,<base64>`.
// No timestamp tolerance: Zapier may run perform well after its hook accepted the request, and a rejected event is lost.
const isSignedBy = (secret, headers, body) => {
  const id = header(headers, 'webhook-id');
  const timestamp = header(headers, 'webhook-timestamp');
  const signatures = header(headers, 'webhook-signature');
  if (!id || !timestamp || !signatures || typeof body !== 'string') {
    return false;
  }
  const expected = crypto
    .createHmac('sha256', Buffer.from(secret, 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest();
  return signatures.split(' ').some((signature) => {
    const [version, value] = signature.split(',');
    const given = Buffer.from(value || '', 'base64');
    return version === 'v1' && given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
};

const validationSample = {
  email: 'alice@example.com',
  normalized: 'alice@example.com',
  validity: 'valid',
  validated_at: '2026-06-15T14:32:01+00:00',
  uses_greylist: false,
  retry_after: null,
  is_disposable: false,
  is_consumer: false,
  is_domain_catchall: false,
  mx_records: ['mx1.example.com'],
  gateway: null,
};

const validationFields = [
  { key: 'email', label: 'Email' },
  { key: 'normalized', label: 'Normalized Email' },
  { key: 'validity', label: 'Validity' },
  { key: 'validated_at', label: 'Validated At', type: 'datetime' },
  { key: 'uses_greylist', label: 'Uses Greylisting', type: 'boolean' },
  { key: 'retry_after', label: 'Retry After', type: 'datetime' },
  { key: 'is_disposable', label: 'Is Disposable', type: 'boolean' },
  { key: 'is_consumer', label: 'Is Consumer Mailbox', type: 'boolean' },
  { key: 'is_domain_catchall', label: 'Is Catch-all Domain', type: 'boolean' },
  { key: 'mx_records', label: 'MX Records', list: true },
  { key: 'gateway', label: 'Mail Gateway' },
];

const orderSample = {
  id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  order_id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  email_count: 2,
  created_at: '2026-06-15T14:32:01+00:00',
  status: 'delivered',
  smtp_only: false,
  download_url: 'https://q5cdn.com/mx1/0123456789abcdef.jsonl?expires=1781620321&sig=cd34',
};

const orderFields = [
  { key: 'order_id', label: 'Order ID' },
  { key: 'email_count', label: 'Email Count', type: 'integer' },
  { key: 'created_at', label: 'Created At', type: 'datetime' },
  { key: 'status', label: 'Status' },
  { key: 'smtp_only', label: 'SMTP Only', type: 'boolean' },
  { key: 'download_url', label: 'Results Download URL' },
];

const validities = ['valid', 'maybe_valid', 'ambiguous', 'invalid', 'unchecked'];

const bulkOrderDelivered = {
  key: 'bulk_order_delivered',
  noun: 'Bulk Order',
  display: {
    label: 'Bulk Validation Finished',
    description: 'Triggers when a bulk validation order finishes and its results are ready.',
  },
  operation: {
    type: 'hook',
    performSubscribe: async (z, bundle) => {
      const response = await z.request({
        url: `${apiUrl()}/v1/webhooks`,
        method: 'POST',
        body: { url: bundle.targetUrl },
      });
      return { id: response.data.webhook.id, secret: response.data.secret };
    },
    performUnsubscribe: async (z, bundle) => {
      const response = await z.request({
        url: `${apiUrl()}/v1/webhooks/${encodeURIComponent(bundle.subscribeData.id)}`,
        method: 'DELETE',
        skipThrowForStatus: true,
      });
      if (response.status !== 404) {
        response.throwForStatus();
      }
      return {};
    },
    perform: async (z, bundle) => {
      const { id, secret } = bundle.subscribeData;
      if (!isSignedBy(secret, bundle.rawRequest.headers, bundle.rawRequest.content)) {
        throw new z.errors.Error('The webhook is not signed by InboxTrue.', 'InvalidSignature', 401);
      }
      const event = bundle.cleanedRequest;
      if (event.type === 'webhook.verify') {
        // Catch hooks reply with Zapier's own body, so the challenge goes back through the API instead.
        await z.request({
          url: `${apiUrl()}/v1/webhooks/${encodeURIComponent(id)}/verify`,
          method: 'POST',
          body: { challenge: event.data.challenge },
        });
        return [];
      }
      if (event.type !== 'email.bulk.validated') {
        return [];
      }
      return [{ id: event.data.order_id, ...event.data }];
    },
    performList: async (z) => {
      const response = await z.request({ url: `${apiUrl()}/v1/email/validate/bulk`, params: { status: 'delivered' } });
      return response.data.orders.map((order) => ({
        id: order.order_id,
        ...order,
        results_url: `${orderUrl(order.order_id)}/results`,
      }));
    },
    sample: {
      ...orderSample,
      results_url: `${orderUrl(orderSample.order_id)}/results`,
      validities: { valid: 1, maybe_valid: 0, ambiguous: 0, invalid: 1, unchecked: 0 },
    },
    outputFields: [
      ...orderFields,
      { key: 'results_url', label: 'Results URL' },
      ...validities.map((validity) => ({ key: `validities__${validity}`, label: `Count: ${validity}`, type: 'integer' })),
    ],
  },
};

const validateEmail = {
  key: 'validate_email',
  noun: 'Email',
  display: {
    label: 'Validate Email',
    description: 'Checks whether an email address can receive mail. Uses 1 credit per checked address.',
  },
  operation: {
    inputFields: [{ key: 'email', label: 'Email', required: true }],
    perform: async (z, bundle) => {
      const response = await z.request({
        url: `${apiUrl()}/v1/email/validate`,
        params: { email: bundle.inputData.email, timeout: validateTimeoutSeconds },
      });
      return response.data;
    },
    sample: validationSample,
    outputFields: validationFields,
  },
};

const createBulkOrder = {
  key: 'create_bulk_order',
  noun: 'Bulk Order',
  display: {
    label: 'Validate List of Emails',
    description:
      'Submits up to 200,000 emails for validation in the background. Use the "Bulk Validation Finished" trigger to act on the results.',
  },
  operation: {
    inputFields: [
      {
        key: 'emails',
        label: 'Emails',
        required: true,
        list: true,
        helpText: 'Map a list of emails, or paste addresses separated by new lines or commas. Duplicates are removed.',
      },
    ],
    perform: async (z, bundle) => {
      // Zapier passes a bare string when a single value is mapped into a list field.
      const emails = [].concat(bundle.inputData.emails || []).flatMap((value) => String(value).split(/[\s,;]+/)).filter(Boolean);
      if (emails.length === 0) {
        throw new z.errors.Error('Provide at least one email address.', 'InvalidData', 400);
      }
      const response = await z.request({ url: `${apiUrl()}/v1/email/validate/bulk`, method: 'POST', body: { emails } });
      return { id: response.data.order_id, ...response.data };
    },
    sample: { id: orderSample.order_id, order_id: orderSample.order_id, email_count: 2, status: 'processing', smtp_only: false },
    outputFields: [
      { key: 'order_id', label: 'Order ID' },
      { key: 'email_count', label: 'Email Count', type: 'integer' },
      { key: 'status', label: 'Status' },
    ],
  },
};

const findBulkOrder = {
  key: 'find_bulk_order',
  noun: 'Bulk Order',
  display: {
    label: 'Find Bulk Order',
    description: 'Looks up a bulk validation order to check its progress.',
  },
  operation: {
    inputFields: [{ key: 'order_id', label: 'Order ID', required: true }],
    perform: async (z, bundle) => {
      const order = await getOrMissing(z, orderUrl(bundle.inputData.order_id));
      return order ? [{ id: order.order_id, ...order }] : [];
    },
    sample: { ...orderSample, chunk_count: 1, chunks_completed: 1 },
    outputFields: [
      ...orderFields,
      { key: 'chunk_count', label: 'Chunk Count', type: 'integer' },
      { key: 'chunks_completed', label: 'Chunks Completed', type: 'integer' },
    ],
  },
};

const findBulkResults = {
  key: 'find_bulk_results',
  noun: 'Bulk Results',
  display: {
    label: 'Find Bulk Validation Results',
    description: `Gets the per-address results of a finished bulk order as line items, up to the first ${maxResults}.`,
  },
  operation: {
    inputFields: [{ key: 'order_id', label: 'Order ID', required: true }],
    perform: async (z, bundle) => {
      const page = await getOrMissing(z, `${orderUrl(bundle.inputData.order_id)}/results`, { limit: maxResults });
      if (!page) {
        return [];
      }
      return [{ id: page.order_id, order_id: page.order_id, has_more: page.has_more, results: page.results }];
    },
    sample: { id: orderSample.order_id, order_id: orderSample.order_id, has_more: false, results: [validationSample] },
    outputFields: [
      { key: 'order_id', label: 'Order ID' },
      { key: 'has_more', label: `More Than ${maxResults} Results`, type: 'boolean' },
      ...validationFields.map((field) => ({ ...field, key: `results[]${field.key}`, label: `Results ${field.label}` })),
    ],
  },
};

module.exports = {
  version: require('./package.json').version,
  platformVersion: require('zapier-platform-core').version,
  authentication: {
    type: 'custom',
    fields: [
      {
        key: 'api_key',
        label: 'API Key',
        required: true,
        type: 'password',
        helpText: 'Create one on the [API keys page](https://inboxtrue.com/keys) of your InboxTrue dashboard.',
      },
    ],
    test: async (z) => (await z.request({ url: `${apiUrl()}/v1/credits` })).data,
  },
  beforeRequest: [addAuthHeader],
  afterResponse: [handleErrors],
  triggers: { [bulkOrderDelivered.key]: bulkOrderDelivered },
  creates: { [validateEmail.key]: validateEmail, [createBulkOrder.key]: createBulkOrder },
  searches: { [findBulkOrder.key]: findBulkOrder, [findBulkResults.key]: findBulkResults },
};
