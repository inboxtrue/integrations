import { NodeConnectionTypes, type INodeType, type INodeTypeDescription } from 'n8n-workflow';

const forEmail = { resource: ['email'] };
const forBulkOrder = { resource: ['bulkOrder'] };
const forOrderId = { resource: ['bulkOrder'], operation: ['get', 'getResults'] };
const forResults = { resource: ['bulkOrder'], operation: ['getResults'] };

export class InboxTrue implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'InboxTrue',
		name: 'inboxTrue',
		icon: { light: 'file:../../icons/inboxtrue.svg', dark: 'file:../../icons/inboxtrue.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Validate email addresses with InboxTrue',
		defaults: { name: 'InboxTrue' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'inboxTrueApi', required: true }],
		requestDefaults: {
			baseURL: 'https://api.inboxtrue.com',
			headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
		},
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Bulk Order', value: 'bulkOrder' },
					{ name: 'Email', value: 'email' },
				],
				default: 'email',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: forEmail },
				options: [
					{
						name: 'Validate',
						value: 'validate',
						action: 'Validate an email address',
						description:
							'Check whether an address can receive mail. Uses 1 credit per checked address.',
						routing: { request: { method: 'GET', url: '/v1/email/validate' } },
					},
				],
				default: 'validate',
			},
			{
				displayName: 'Email',
				name: 'email',
				type: 'string',
				placeholder: 'name@email.com',
				required: true,
				displayOptions: { show: forEmail },
				default: '',
				routing: { send: { type: 'query', property: 'email' } },
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: forBulkOrder },
				options: [
					{
						name: 'Create',
						value: 'create',
						action: 'Validate a list of emails',
						description: 'Submit up to 200,000 emails for validation in the background',
						routing: { request: { method: 'POST', url: '/v1/email/validate/bulk' } },
					},
					{
						name: 'Get',
						value: 'get',
						action: 'Get a bulk order',
						description: 'Get the progress of a bulk validation order',
						routing: {
							request: {
								method: 'GET',
								url: '=/v1/email/validate/bulk/{{ toPathSegment($parameter.orderId) }}',
							},
						},
					},
					{
						name: 'Get Results',
						value: 'getResults',
						action: 'Get the results of a bulk order',
						description: 'Get the per-address results of a delivered bulk order',
						routing: {
							request: {
								method: 'GET',
								url: '=/v1/email/validate/bulk/{{ toPathSegment($parameter.orderId) }}/results',
							},
							output: {
								postReceive: [{ type: 'rootProperty', properties: { property: 'results' } }],
							},
						},
					},
				],
				default: 'create',
			},
			{
				displayName: 'Emails',
				name: 'emails',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				displayOptions: { show: { resource: ['bulkOrder'], operation: ['create'] } },
				default: '',
				description:
					'Addresses separated by new lines or commas, or an expression returning a list. Duplicates are removed.',
				routing: {
					send: {
						type: 'body',
						property: 'emails',
						value:
							'={{ [].concat($value).flatMap((value) => String(value).split(/[\\s,;]+/)).filter(Boolean) }}',
					},
				},
			},
			{
				displayName: 'Order ID',
				name: 'orderId',
				type: 'string',
				required: true,
				displayOptions: { show: forOrderId },
				default: '',
			},
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				displayOptions: { show: forResults },
				default: false,
				description: 'Whether to return all results or only up to a given limit',
				routing: {
					send: { paginate: '={{ $value }}' },
					operations: {
						pagination: {
							type: 'generic',
							properties: {
								continue: '={{ $response.body.has_more }}',
								request: { qs: { cursor: '={{ $response.body.next_cursor }}' } },
							},
						},
					},
				},
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				displayOptions: { show: { ...forResults, returnAll: [false] } },
				typeOptions: { minValue: 1, maxValue: 1000 },
				default: 50,
				description: 'Max number of results to return',
				routing: {
					send: { type: 'query', property: 'limit' },
					output: { maxResults: '={{$value}}' },
				},
			},
		],
	};
}
