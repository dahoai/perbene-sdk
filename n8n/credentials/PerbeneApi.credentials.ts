import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

// Optional: the directory works without a key. A free developer key (emailed, see the README) gives the app its
// own request limit instead of the one shared by everything on its server's address.
export class PerbeneApi implements ICredentialType {
	name = 'perbeneApi';

	displayName = 'Perbene API';

	icon: Icon = { light: 'file:perbene.svg', dark: 'file:perbene.dark.svg' };

	documentationUrl = 'https://github.com/dahoai/perbene-sdk/tree/main/n8n#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description: 'Your free Perbene developer key',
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
			baseURL: 'https://api.perbene.ai',
			url: '/directory/v1/key',
			method: 'GET',
		},
	};
}
