'use strict';

// What the generator can't read from the spec: which operations become which Make modules, how a search pages
// through results, and the connection, Base and webhook every module relies on.

const app = {
  name: 'inboxtrue',
  label: 'InboxTrue',
  description: 'Validate email addresses one at a time or in bulk.',
  language: 'en',
};

const moduleTypes = { action: 4, search: 9, instantTrigger: 10, universal: 12 };

// Operations no module calls: the webhook lifecycle runs through the webhook's attach and detach, and a delivered
// order's results are read through /results rather than its chunks.
const excludedOperations = [
  'listBulkOrderChunks',
  'createWebhookSubscription',
  'listWebhookSubscriptions',
  'deleteWebhookSubscription',
  'confirmWebhookSubscription',
];

const authorization = 'Bearer {{connection.apiKey}}';

function base(apiUrl) {
  return {
    baseUrl: apiUrl,
    headers: { authorization },
    response: { error: { message: '[{{statusCode}}] {{body.msg}}' } },
    log: { sanitize: ['request.headers.authorization'] },
  };
}

function connection(apiUrl) {
  return {
    name: 'inboxtrue',
    label: 'InboxTrue',
    type: 'basic',
    parameters: [
      {
        name: 'apiKey',
        type: 'password',
        label: 'API key',
        required: true,
        help: 'Create an API key on the [keys page](https://inboxtrue.com/keys) of your InboxTrue dashboard.',
      },
    ],
    // Connection checks don't inherit Base. Reading the credit balance costs nothing.
    api: {
      url: `${apiUrl}/v1/credits`,
      method: 'GET',
      headers: { authorization: 'Bearer {{parameters.apiKey}}' },
      response: { error: { message: '[{{statusCode}}] {{body.msg}}' } },
      log: { sanitize: ['request.headers.authorization'] },
    },
  };
}

const webhook = {
  name: 'bulk_order_delivered',
  label: 'Bulk order delivered',
  type: 'web',
  connection: 'inboxtrue',
  parameters: [],
  api: {
    verification: {
      condition: "{{body.type == 'webhook.verify'}}",
      respond: { type: 'json', status: 200, body: { challenge: '{{body.data.challenge}}' } },
    },
    condition: "{{body.type == 'email.bulk.validated'}}",
    respond: { status: 200 },
  },
  attach: {
    url: '/v1/webhooks',
    method: 'POST',
    body: { url: '{{webhook.url}}' },
    response: { data: { externalHookId: '{{body.webhook.id}}' } },
  },
  detach: { url: '/v1/webhooks/{{webhook.externalHookId}}', method: 'DELETE' },
};

const searchLimit = {
  name: 'limit',
  type: 'uinteger',
  label: 'Limit',
  required: true,
  default: 500,
  help: 'The most bundles to return in one execution cycle.',
  validate: { min: 1, max: 3200 },
};

const modules = [
  {
    name: 'validate_email',
    label: 'Validate an Email Address',
    operationId: 'validateEmail',
    type: 'action',
    crud: 'read',
    // Make stops waiting for a request after 40 seconds, under the API's own 90 second ceiling.
    fields: {
      timeout: {
        default: 30,
        validate: { min: 1, max: 35 },
        help: 'Maximum time in seconds to wait for validation. Make stops waiting for a module after 40 seconds.',
      },
    },
  },
  {
    name: 'create_bulk_order',
    label: 'Validate a List of Email Addresses',
    operationId: 'createBulkOrder',
    type: 'action',
    crud: 'create',
  },
  { name: 'get_bulk_order', label: 'Get a Bulk Order', operationId: 'getBulkOrder', type: 'action', crud: 'read' },
  {
    name: 'list_bulk_orders',
    label: 'List Bulk Orders',
    operationId: 'listBulkOrders',
    type: 'search',
    iterate: 'orders',
    pagingParameters: ['page'],
    limit: searchLimit,
    qs: { page: 1 },
    pagination: { qs: { page: '{{pagination.page}}' }, condition: '{{body.has_next}}' },
  },
  {
    name: 'list_bulk_order_results',
    label: 'List Bulk Order Results',
    operationId: 'listBulkOrderResults',
    type: 'search',
    iterate: 'results',
    pagingParameters: ['limit', 'cursor'],
    limit: searchLimit,
    qs: { limit: 500 },
    pagination: { qs: { cursor: '{{body.next_cursor}}' }, condition: '{{body.has_more}}' },
  },
  { name: 'get_credits', label: 'Get Credit Balance', operationId: 'getCredits', type: 'action', crud: 'read' },
  {
    // A webhook body isn't signed in a way Make can check, so the trigger reads the order back from the API with
    // the connection's key and outputs that instead of the payload.
    name: 'watch_bulk_orders',
    label: 'Watch Delivered Bulk Orders',
    description: 'Triggers when a bulk order created with this connection finishes.',
    operationId: 'getBulkOrder',
    type: 'instantTrigger',
    webhook: 'bulk_order_delivered',
    pathFrom: 'payload.data',
  },
];

const universalModule = {
  name: 'make_api_call',
  label: 'Make an API Call',
  description: 'Performs an arbitrary authorized API call.',
  type: 'universal',
  api: {
    url: '{{parameters.url}}',
    method: '{{parameters.method}}',
    headers: { '{{...}}': "{{toCollection(parameters.headers, 'key', 'value')}}" },
    qs: { '{{...}}': "{{toCollection(parameters.qs, 'key', 'value')}}" },
    body: '{{parameters.body}}',
    response: { output: { body: '{{body}}', headers: '{{headers}}', statusCode: '{{statusCode}}' } },
  },
  expect: [
    {
      name: 'url',
      type: 'text',
      label: 'URL',
      required: true,
      help: 'A path relative to the API, such as `/v1/credits`.',
    },
    {
      name: 'method',
      type: 'select',
      label: 'Method',
      required: true,
      default: 'GET',
      options: ['GET', 'POST', 'DELETE'].map((value) => ({ label: value, value })),
    },
    {
      name: 'headers',
      type: 'array',
      label: 'Headers',
      help: 'The Authorization header is added for you.',
      spec: [
        { name: 'key', type: 'text', label: 'Key' },
        { name: 'value', type: 'text', label: 'Value' },
      ],
    },
    {
      name: 'qs',
      type: 'array',
      label: 'Query String',
      spec: [
        { name: 'key', type: 'text', label: 'Key' },
        { name: 'value', type: 'text', label: 'Value' },
      ],
    },
    { name: 'body', type: 'any', label: 'Body' },
  ],
  interface: [
    { name: 'body', type: 'any', label: 'Body' },
    { name: 'headers', type: 'collection', label: 'Headers' },
    { name: 'statusCode', type: 'number', label: 'Status code' },
  ],
};

module.exports = {
  app,
  authorization,
  base,
  connection,
  excludedOperations,
  moduleTypes,
  modules,
  universalModule,
  webhook,
};
