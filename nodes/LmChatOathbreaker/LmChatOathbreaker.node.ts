import type {
	INodeType,
	INodeTypeDescription,
	ISupplyDataFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { supplyModel } from '@n8n/ai-node-sdk';
import { version } from '../../package.json';
import {
	DEFAULT_BASE_URL,
	OathbreakerChatModel,
	REQUEST_TIMEOUT,
	type ApiFailure,
	type ReasoningEffort,
} from './model';
import { properties } from './properties';

type ModelOptions = {
	maxTokens?: number;
	reasoningEffort?: ReasoningEffort;
	temperature?: number;
	topP?: number;
};

type FullResponse<T> = {
	statusCode: number;
	body: T;
};

// Tells the API which integration a request comes from.
const USER_AGENT = `n8n-nodes-oathbreaker/${version}`;

// Where n8n streams an answer, the description of an error is all that the
// person who asked gets to see. So it carries the API's own reason in full.
function describe(failure: ApiFailure): string {
	const reason = /[.?!]$/.test(failure.message) ? failure.message : `${failure.message}.`;
	const details = [
		reason,
		failure.code ? `Error code: ${failure.code}.` : '',
		failure.requestId ? `Request ID: ${failure.requestId}.` : '',
	];
	return details.filter((detail) => detail !== '').join(' ');
}

export class LmChatOathbreaker implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Oathbreaker Chat Model',
		name: 'lmChatOathbreaker',
		icon: {
			light: 'file:../../icons/oathbreaker.svg',
			dark: 'file:../../icons/oathbreaker.dark.svg',
		},
		group: ['transform'],
		version: [1],
		subtitle: '={{ $parameter["model"] }}',
		description:
			'Use the abliterated models that Oathbreaker hosts with the AI Agent and other AI nodes',
		defaults: {
			name: 'Oathbreaker Chat Model',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Language Models', 'Root Nodes'],
				'Language Models': ['Chat Models (Recommended)'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://github.com/Oathbreaker-AI/n8n-nodes-oathbreaker?tab=readme-ov-file',
					},
				],
			},
		},

		inputs: [],

		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],
		credentials: [
			{
				name: 'oathbreakerApi',
				required: true,
			},
		],
		requestDefaults: {
			baseURL: `={{ $credentials?.url || "${DEFAULT_BASE_URL}" }}`,
		},
		properties,
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number) {
		const credentials = await this.getCredentials('oathbreakerApi');
		const modelName = this.getNodeParameter('model', itemIndex) as string;
		const options = this.getNodeParameter('options', itemIndex, {}) as ModelOptions;

		// The API answers a refused request with a reason in the body, so an
		// error status is handed to the model instead of being thrown here.
		const send = async <T>(url: string, body: object, stream: boolean) => {
			const response = (await this.helpers.httpRequestWithAuthentication.call(
				this,
				'oathbreakerApi',
				{
					method: 'POST',
					url,
					body,
					headers: { 'User-Agent': USER_AGENT },
					timeout: REQUEST_TIMEOUT,
					returnFullResponse: true,
					ignoreHttpStatusErrors: true,
					...(stream ? { encoding: 'stream' as const } : { json: true }),
				},
			)) as FullResponse<T>;
			return { status: response.statusCode, body: response.body };
		};

		const model = new OathbreakerChatModel(
			modelName,
			{
				httpRequest: async (url, body) => await send<unknown>(url, body, false),
				openStream: async (url, body) => await send<AsyncIterable<Uint8Array>>(url, body, true),
				apiError: (failure) => {
					const error = new NodeApiError(this.getNode(), { error: { ...failure } } as JsonObject, {
						// With a status, n8n writes its usual message for that status.
						message: failure.status
							? undefined
							: 'The Oathbreaker API stopped in the middle of an answer',
						description: describe(failure),
						httpCode: failure.status ? String(failure.status) : undefined,
						functionality: 'configuration-node',
					});
					// Without a status, n8n would show the API's error code as one.
					if (!failure.status) error.httpCode = null;
					return error;
				},
				usageError: (message, description) =>
					new NodeOperationError(this.getNode(), message, {
						description,
						functionality: 'configuration-node',
					}),
			},
			{
				baseURL: (credentials.url as string | undefined) || DEFAULT_BASE_URL,
				maxTokens: options.maxTokens,
				reasoningEffort: options.reasoningEffort,
				temperature: options.temperature,
				topP: options.topP,
			},
		);

		return supplyModel(this, model);
	}
}
