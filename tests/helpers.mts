/**
 * What the tests share: the node running against the local stand-in, outside n8n.
 *
 * `supplyData` is the real one. Around it stands a small copy of the part of
 * n8n it talks to: the credential, the node's settings and the HTTP helper.
 */
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';

import { OathbreakerApi } from '../credentials/OathbreakerApi.credentials.ts';
import { LmChatOathbreaker } from '../nodes/LmChatOathbreaker/LmChatOathbreaker.node.ts';
import { MockApi } from './mock-api.mts';

type Json = Record<string, any>;

// n8n gives every node one copy of LangChain. Here the copy is the one the SDK
// itself loads, so that a message made in a test is a message to the SDK too.
const fromHere = createRequire(import.meta.url);
const fromSdk = createRequire(fromHere.resolve('@n8n/ai-node-sdk'));
const fromUtilities = createRequire(fromSdk.resolve('@n8n/ai-utilities'));

export const { AIMessage, AIMessageChunk, HumanMessage, SystemMessage, ToolMessage } =
	fromUtilities('@langchain/core/messages') as Json;
export const { tool } = fromUtilities('@langchain/core/tools') as Json;
export const { z } = fromUtilities('zod') as Json;

/** Start the stand-in, run the test, stop the stand-in. */
export async function withApi(run: (api: MockApi) => Promise<void>): Promise<void> {
	const api = await new MockApi().start();
	try {
		await run(api);
	} finally {
		await api.stop();
	}
}

export interface Settings {
	model?: string;
	options?: Json;
	apiKey?: string;
	url?: string;
}

export interface Supplied {
	/** What the node hands to the AI Agent: a LangChain chat model. */
	model: any;
	/** The options of every call the node made to n8n's HTTP helper. */
	helperCalls: Json[];
	/** What the node reported to n8n as its output, one entry per call to the model. */
	outputs: any[];
}

/**
 * n8n's `httpRequestWithAuthentication`, as far as the node uses it: it signs
 * the request with the credential, sends JSON, and returns either the body or
 * the full response, and either parsed or as a stream.
 */
async function httpRequestWithAuthentication(credentials: Json, options: Json): Promise<unknown> {
	const signed = await new OathbreakerApi().authenticate(
		credentials as any,
		{
			...options,
			headers: { ...options.headers },
		} as any,
	);
	const response = await fetch(String(signed.url), {
		method: signed.method,
		headers: { 'Content-Type': 'application/json', ...(signed.headers as Record<string, string>) },
		body: signed.body === undefined ? undefined : JSON.stringify(signed.body),
	});
	if (!options.ignoreHttpStatusErrors && response.status >= 400) {
		throw new Error(`Request failed with status code ${response.status}`);
	}
	let body: unknown;
	if (options.encoding === 'stream') {
		body = Readable.fromWeb(response.body as any);
	} else {
		const raw = await response.text();
		try {
			body = JSON.parse(raw);
		} catch {
			body = raw;
		}
	}
	if (!options.returnFullResponse) return body;
	return { body, headers: Object.fromEntries(response.headers), statusCode: response.status };
}

/** Where the node sends its requests: the stand-in, or the API itself in the live tests. */
export interface Target {
	key: string;
	baseUrl: string;
}

/** Run the node's `supplyData` the way n8n does when an AI Agent asks for its model. */
export async function supply(api: Target, settings: Settings = {}): Promise<Supplied> {
	const credentials = { apiKey: settings.apiKey ?? api.key, url: settings.url ?? api.baseUrl };
	const helperCalls: Json[] = [];
	const outputs: any[] = [];
	const node = {
		id: '5f0f3e9c-0000-4000-8000-000000000001',
		name: 'Oathbreaker Chat Model',
		type: 'n8n-nodes-oathbreaker.lmChatOathbreaker',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
	};
	const context = {
		getNode: () => node,
		getCredentials: async () => credentials,
		getNodeParameter: (name: string, _item: number, fallback?: unknown) => {
			if (name === 'model') return settings.model ?? 'oathbreaker-glm-5.3';
			if (name === 'options') return settings.options ?? fallback;
			return fallback;
		},
		addInputData: () => ({ index: outputs.length }),
		addOutputData: (_type: string, _index: number, data: unknown) => {
			outputs.push(data);
		},
		getNextRunIndex: () => 0,
		logAiEvent: () => {},
		logger: { debug() {}, info() {}, warn() {}, error() {} },
		helpers: {
			async httpRequestWithAuthentication(_credentialType: string, options: Json) {
				helperCalls.push(options);
				return await httpRequestWithAuthentication(credentials, options);
			},
		},
	};
	const supplied = await new LmChatOathbreaker().supplyData.call(context as any, 0);
	return { model: supplied.response, helperCalls, outputs };
}

/** A tool as the AI Agent hands it to the model: a name, a description and a zod schema. */
export function weatherTool(): any {
	return tool(async ({ city }: { city: string }) => `Sunny in ${city}`, {
		name: 'get_weather',
		description: 'Look up the weather in a city',
		schema: z.object({ city: z.string().describe('The city') }),
	});
}

/** Read a stream to its end and add the pieces up into one message. */
export async function collect(
	stream: AsyncIterable<any>,
): Promise<{ message: any; chunks: any[] }> {
	const chunks: any[] = [];
	let message: any;
	for await (const chunk of stream) {
		chunks.push(chunk);
		message = message ? message.concat(chunk) : chunk;
	}
	return { message, chunks };
}

/** The text of a message, whether its content is a string or a list of blocks. */
export function textOf(message: any): string {
	if (typeof message.content === 'string') return message.content;
	return message.content
		.filter((block: Json) => block.type === 'text')
		.map((block: Json) => block.text)
		.join('');
}

/** The reasoning blocks of a message, joined. */
export function reasoningOf(message: any): string {
	if (typeof message.content === 'string') return '';
	return message.content
		.filter((block: Json) => block.type === 'reasoning')
		.map((block: Json) => block.reasoning)
		.join('');
}
