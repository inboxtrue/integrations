import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class InboxTrueApi implements ICredentialType {
	name = 'inboxTrueApi';

	displayName = 'InboxTrue API';

	icon: Icon = { light: 'file:../icons/inboxtrue.svg', dark: 'file:../icons/inboxtrue.dark.svg' };

	documentationUrl = 'https://inboxtrue.com/docs';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			description: 'Create one on the API keys page of your InboxTrue dashboard',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.inboxtrue.com',
			url: '/v1/credits',
		},
	};
}
