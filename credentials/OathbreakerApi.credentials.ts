import type {
	ICredentialDataDecryptedObject,
	ICredentialTestRequest,
	ICredentialType,
	IHttpRequestOptions,
	INodeProperties,
	Icon,
} from 'n8n-workflow';

export class OathbreakerApi implements ICredentialType {
	name = 'oathbreakerApi';

	displayName = 'Oathbreaker API';

	icon: Icon = {
		light: 'file:../icons/oathbreaker.svg',
		dark: 'file:../icons/oathbreaker.dark.svg',
	};

	documentationUrl = 'https://oathbreaker.ai/docs';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description: 'Create a key in your dashboard at https://oathbreaker.ai/dashboard',
		},
		{
			displayName: 'Base URL',
			name: 'url',
			type: 'string',
			default: 'https://oathbreaker.ai/v1',
			description: 'The address of the API. Leave it as it is unless you were given another one.',
		},
	];

	// The model list costs nothing, and the API refuses it when the key is wrong.
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials?.url || "https://oathbreaker.ai/v1"}}',
			url: '/models',
		},
	};

	async authenticate(
		credentials: ICredentialDataDecryptedObject,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		requestOptions.headers ??= {};

		// A key pasted with a space or a line break at its end is still the key.
		requestOptions.headers['Authorization'] = `Bearer ${String(credentials.apiKey).trim()}`;

		return requestOptions;
	}
}
