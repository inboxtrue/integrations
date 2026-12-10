import { createHmac, timingSafeEqual } from 'crypto';
import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IHookFunctions,
	type IHttpRequestMethods,
	type INodeType,
	type INodeTypeDescription,
	type IWebhookFunctions,
	type IWebhookResponseData,
} from 'n8n-workflow';

const apiUrl = 'https://api.inboxtrue.com';

interface Subscription {
	id: string;
	url: string;
	status: string;
}

interface StaticData {
	webhookId?: string;
	secret?: string;
}

async function apiRequest(
	this: IHookFunctions,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
) {
	return await this.helpers.httpRequestWithAuthentication.call(this, 'inboxTrueApi', {
		method,
		url: `${apiUrl}${path}`,
		body,
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	});
}

async function deleteSubscription(this: IHookFunctions, id: string) {
	const response = await apiRequest.call(this, 'DELETE', `/v1/webhooks/${encodeURIComponent(id)}`);
	if (response.statusCode >= 400 && response.statusCode !== 404) {
		throw new NodeOperationError(
			this.getNode(),
			`InboxTrue could not delete webhook ${id}: HTTP ${response.statusCode}`,
		);
	}
}

// https://www.standardwebhooks.com: HMAC-SHA256 of `${id}.${timestamp}.${body}`, sent as space separated `v1,<base64>`.
function isSignedBy(secret: string, headers: IDataObject, body: Buffer | string): boolean {
	const id = headers['webhook-id'];
	const timestamp = headers['webhook-timestamp'];
	const signatures = headers['webhook-signature'];
	if (typeof id !== 'string' || typeof timestamp !== 'string' || typeof signatures !== 'string') {
		return false;
	}
	const expected = createHmac('sha256', Buffer.from(secret, 'base64'))
		.update(`${id}.${timestamp}.`)
		.update(body)
		.digest();
	return signatures.split(' ').some((signature) => {
		const [version, value] = signature.split(',');
		const given = Buffer.from(value ?? '', 'base64');
		return version === 'v1' && given.length === expected.length && timingSafeEqual(given, expected);
	});
}

export class InboxTrueTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'InboxTrue Trigger',
		name: 'inboxTrueTrigger',
		icon: { light: 'file:../../icons/inboxtrue.svg', dark: 'file:../../icons/inboxtrue.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: 'Bulk validation finished',
		description: 'Starts the workflow when an InboxTrue bulk validation order finishes',
		defaults: { name: 'InboxTrue Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'inboxTrueApi', required: true }],
		webhooks: [
			{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' },
		],
		properties: [
			{
				displayName:
					'Triggers when a bulk order created with this credential finishes, with the order, its result counts and a link to its results',
				name: 'notice',
				type: 'notice',
				default: '',
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as StaticData;
				const url = this.getNodeWebhookUrl('default');
				const response = await apiRequest.call(this, 'GET', '/v1/webhooks');
				if (response.statusCode >= 400) {
					throw new NodeOperationError(
						this.getNode(),
						`InboxTrue could not list webhooks: HTTP ${response.statusCode}`,
					);
				}
				const subscriptions = response.body.webhooks as Subscription[];
				const ours = subscriptions.find((s) => s.id === data.webhookId && s.url === url);
				if (ours && ours.status !== 'failed' && data.secret) {
					return true;
				}
				// Without its secret a subscription's events can't be checked, so start over.
				for (const subscription of subscriptions.filter((s) => s.url === url)) {
					await deleteSubscription.call(this, subscription.id);
				}
				delete data.webhookId;
				delete data.secret;
				return false;
			},
			async create(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as StaticData;
				const response = await apiRequest.call(this, 'POST', '/v1/webhooks', {
					url: this.getNodeWebhookUrl('default'),
				});
				if (response.statusCode >= 400) {
					const message = response.body?.msg ?? `HTTP ${response.statusCode}`;
					throw new NodeOperationError(
						this.getNode(),
						`InboxTrue could not subscribe the webhook: ${message}`,
					);
				}
				data.webhookId = response.body.webhook.id;
				data.secret = response.body.secret;
				return true;
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as StaticData;
				if (data.webhookId) {
					await deleteSubscription.call(this, data.webhookId);
				}
				delete data.webhookId;
				delete data.secret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const { secret } = this.getWorkflowStaticData('node') as StaticData;
		const request = this.getRequestObject();
		if (!secret || !isSignedBy(secret, this.getHeaderData(), request.rawBody)) {
			const response = this.getResponseObject();
			response.status(401).send('Invalid signature');
			return { noWebhookResponse: true };
		}
		const event = this.getBodyData();
		const data = event.data as IDataObject;
		if (event.type === 'webhook.verify') {
			return { webhookResponse: { challenge: data.challenge } };
		}
		if (event.type !== 'email.bulk.validated') {
			return {};
		}
		return { workflowData: [this.helpers.returnJsonArray(data)] };
	}
}
