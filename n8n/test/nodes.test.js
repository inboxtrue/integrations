'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');

const YAML = require('yaml');

const { InboxTrue } = require('../dist/nodes/InboxTrue/InboxTrue.node');
const { InboxTrueTrigger } = require('../dist/nodes/InboxTrueTrigger/InboxTrueTrigger.node');

const trigger = new InboxTrueTrigger();
const hooks = trigger.webhookMethods.default;
const webhookUrl = 'https://n8n.example.com/webhook/abc/webhook';
// The example secret from the API spec; signatures computed independently with Python's hmac.
const secret = 'BwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSY=';

// Stands in for the n8n hook context, recording the API calls the hooks make.
const hookContext = (staticData, replies) => {
	const calls = [];
	return {
		calls,
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () => webhookUrl,
		getNode: () => ({ name: 'InboxTrue Trigger' }),
		helpers: {
			httpRequestWithAuthentication: async (credential, options) => {
				calls.push({ credential, method: options.method, url: options.url, body: options.body });
				const [statusCode, body] = replies.shift();
				return { statusCode, body };
			},
		},
	};
};

describe('subscription', () => {
	it('subscribes the workflow url and keeps the id and secret', async () => {
		const staticData = {};
		const context = hookContext(staticData, [
			[200, { webhook: { id: 'w1', status: 'pending' }, secret }],
		]);
		assert.equal(await hooks.create.call(context), true);
		assert.deepEqual(context.calls, [
			{
				credential: 'inboxTrueApi',
				method: 'POST',
				url: 'https://api.inboxtrue.com/v1/webhooks',
				body: { url: webhookUrl },
			},
		]);
		assert.deepEqual(staticData, { webhookId: 'w1', secret });
	});

	it('keeps a subscription it holds the secret for', async () => {
		const staticData = { webhookId: 'w1', secret };
		const context = hookContext(staticData, [
			[200, { webhooks: [{ id: 'w1', url: webhookUrl, status: 'verified' }] }],
		]);
		assert.equal(await hooks.checkExists.call(context), true);
	});

	it('replaces a subscription to its url whose secret it lost', async () => {
		const staticData = {};
		const context = hookContext(staticData, [
			[200, { webhooks: [{ id: 'w0', url: webhookUrl, status: 'verified' }] }],
			[204, ''],
		]);
		assert.equal(await hooks.checkExists.call(context), false);
		assert.deepEqual(
			context.calls.map((call) => `${call.method} ${call.url}`),
			[
				'GET https://api.inboxtrue.com/v1/webhooks',
				'DELETE https://api.inboxtrue.com/v1/webhooks/w0',
			],
		);
	});

	it('unsubscribes, tolerating a subscription that is already gone', async () => {
		const staticData = { webhookId: 'w1', secret };
		const context = hookContext(staticData, [[404, { msg: 'Webhook not found.' }]]);
		assert.equal(await hooks.delete.call(context), true);
		assert.deepEqual(staticData, {});
	});
});

describe('webhook', () => {
	const timestamp = '1781620321';
	const delivered = {
		id: 'd1',
		signature: 'v1,O2FVJhj7r5WpxcHRfgckBcapmwEcEpbaVAZdUO+MF3g=',
		content:
			'{"id":"d1","type":"email.bulk.validated","timestamp":"2026-06-16T14:32:01+00:00","data":{"order_id":"o1","email_count":2,"status":"delivered","validities":{"valid":1,"invalid":1}}}',
	};
	const verify = {
		id: 'd2',
		signature: 'v1,NV+M2nKYcEOWWbmabBu8yYvt9zqbvY+qRcdaQt/1PZU=',
		content:
			'{"id":"d2","type":"webhook.verify","timestamp":"2026-06-16T14:32:01+00:00","data":{"challenge":"c1"}}',
	};
	const receive = (event) => {
		const reply = {};
		const context = {
			getWorkflowStaticData: () => ({ webhookId: 'w1', secret }),
			getRequestObject: () => ({ rawBody: Buffer.from(event.content) }),
			getHeaderData: () => ({
				'webhook-id': event.id,
				'webhook-timestamp': timestamp,
				'webhook-signature': `v1,bm90IGl0 ${event.signature}`,
			}),
			getBodyData: () => JSON.parse(event.content),
			getResponseObject: () => ({
				status(code) {
					reply.status = code;
					return this;
				},
				send(body) {
					reply.body = body;
				},
			}),
			helpers: { returnJsonArray: (json) => [{ json }] },
		};
		return trigger.webhook.call(context).then((result) => ({ result, reply }));
	};

	it('starts the workflow with the delivered order', async () => {
		const { result } = await receive(delivered);
		assert.deepEqual(result, {
			workflowData: [
				[
					{
						json: {
							order_id: 'o1',
							email_count: 2,
							status: 'delivered',
							validities: { valid: 1, invalid: 1 },
						},
					},
				],
			],
		});
	});

	it('answers the verification challenge without starting the workflow', async () => {
		const { result } = await receive(verify);
		assert.deepEqual(result, { webhookResponse: { challenge: 'c1' } });
	});

	it('refuses a body that does not match its signature', async () => {
		const forged = {
			...delivered,
			content: delivered.content.replace('"email_count":2', '"email_count":3'),
		};
		const { result, reply } = await receive(forged);
		assert.deepEqual(result, { noWebhookResponse: true });
		assert.equal(reply.status, 401);
	});
});

describe('requests match the API spec', () => {
	const spec = YAML.parse(
		fs.readFileSync(path.join(__dirname, '..', '..', 'openapi.yaml'), 'utf8'),
	);
	const resolve = (schema) =>
		schema.$ref ? resolve(spec.components.schemas[schema.$ref.split('/').pop()]) : schema;
	const properties = (schema) => {
		const resolved = resolve(schema);
		return Object.assign(
			{},
			...[...(resolved.allOf || []), ...(resolved.anyOf || [])].map(properties),
			resolved.properties || {},
		);
	};

	const { properties: parameters } = new InboxTrue().description;
	const operations = parameters
		.filter((parameter) => parameter.name === 'operation')
		.flatMap((parameter) =>
			parameter.options.map((option) => ({
				resource: parameter.displayOptions.show.resource[0],
				option,
			})),
		);
	const shownFor = (parameter, resource, operation) => {
		const show = parameter.displayOptions?.show ?? {};
		return (
			show.resource?.includes(resource) && (!show.operation || show.operation.includes(operation))
		);
	};
	const specOperation = (method, url) => {
		const template = url.replace(/^=/, '').replace(/\{\{.*?\}\}/g, '{}');
		const [specPath, methods] = Object.entries(spec.paths).find(
			([candidate]) => candidate.replace(/\{[^}]+\}/g, '{}') === template,
		) ?? [url, {}];
		return methods[method.toLowerCase()] ?? assert.fail(`${method} ${specPath} is not in the spec`);
	};

	for (const { resource, option } of operations) {
		it(`${resource} ${option.value}`, () => {
			const { method, url } = option.routing.request;
			const operation = specOperation(method, url);
			const sent = parameters
				.filter(
					(parameter) => shownFor(parameter, resource, option.value) && parameter.routing?.send,
				)
				.map((parameter) => parameter.routing);
			const query = [
				...sent
					.filter((routing) => routing.send.type === 'query')
					.map((routing) => routing.send.property),
				...sent.flatMap((routing) =>
					Object.keys(routing.operations?.pagination?.properties.request.qs ?? {}),
				),
			];
			const queryParameters = (operation.parameters ?? [])
				.filter((p) => p.in === 'query')
				.map((p) => p.name);
			assert.deepEqual(
				query.filter((name) => !queryParameters.includes(name)),
				[],
			);

			const body = sent
				.filter((routing) => routing.send.type === 'body')
				.map((routing) => routing.send.property);
			const bodySchema = operation.requestBody?.content['application/json']?.schema ?? {};
			assert.deepEqual(
				body.filter((name) => !(name in properties(bodySchema))),
				[],
			);

			const root = option.routing.output?.postReceive?.find((step) => step.type === 'rootProperty');
			if (root) {
				const response = operation.responses['200'].content['application/json'].schema;
				assert.ok(root.properties.property in properties(response));
			}
		});
	}
});
