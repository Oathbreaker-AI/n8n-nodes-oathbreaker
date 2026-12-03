import {
	BaseChatModel,
	getParametersJsonSchema,
	parseSSEStream,
	type ChatModelConfig,
	type FinishReason,
	type GenerateResult,
	type Message,
	type MessageContent,
	type StreamChunk,
	type TokenUsage,
	type Tool,
} from '@n8n/ai-node-sdk';

// Oathbreaker's API takes a fixed set of request fields and refuses a request
// that carries any other one: https://oathbreaker.ai/docs#requests
// Everything this file sends is on that list.

export const DEFAULT_BASE_URL = 'https://oathbreaker.ai/v1';

// Milliseconds. A long answer can take several minutes, and the API reference
// sets its own clients to this value.
export const REQUEST_TIMEOUT = 650_000;

export type ReasoningEffort = 'low' | 'high' | 'max';

export interface OathbreakerChatModelConfig extends ChatModelConfig {
	baseURL?: string;
	reasoningEffort?: ReasoningEffort;
}

export interface ApiResponse<T> {
	status: number;
	body: T;
}

/** A request the API refused, or an answer that failed on the way. */
export interface ApiFailure {
	/** The HTTP status. Left out when a stream that had started well then failed. */
	status?: number;
	code?: string;
	message: string;
	requestId?: string;
}

export interface RequestConfig {
	/** Send a request and wait for the whole answer. Must not throw for an HTTP error status. */
	httpRequest: (url: string, body: object) => Promise<ApiResponse<unknown>>;
	/** Send a request and hand back the answer as it arrives. Must not throw for an HTTP error status. */
	openStream: (url: string, body: object) => Promise<ApiResponse<AsyncIterable<Uint8Array>>>;
	/** Make the error to throw when the API refuses a request, or fails. */
	apiError: (failure: ApiFailure) => Error;
	/**
	 * Make the error to throw when a request cannot be sent, or an answer cannot
	 * be used. Where n8n streams an answer, the description is all that the
	 * person who asked gets to see, so it has to make sense without the message.
	 */
	usageError: (message: string, description: string) => Error;
}

/** Makes the error to throw for something the API does not take. */
type Refuse = (message: string, description: string) => Error;

const plainError: Refuse = (message, description) => new Error(`${message}. ${description}`);

type Json = Record<string, unknown>;

interface ApiToolCall {
	id: string;
	type: 'function';
	function: { name: string; arguments: string };
}

interface ApiMessage {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string | null;
	tool_calls?: ApiToolCall[];
	tool_call_id?: string;
	reasoning_content?: string;
}

interface ApiUsage {
	prompt_tokens?: number;
	completion_tokens?: number;
	total_tokens?: number;
	prompt_tokens_details?: { cached_tokens?: number };
	completion_tokens_details?: { reasoning_tokens?: number };
}

function isRecord(value: unknown): value is Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value ? value : undefined;
}

/** Read the API's error body: `{"error": {"code", "message", "request_id"}}`. */
export function toFailure(status: number | undefined, body: unknown): ApiFailure {
	let parsed = body;
	if (typeof body === 'string') {
		try {
			parsed = JSON.parse(body);
		} catch {
			// Not JSON: an error page from something between n8n and the API.
			parsed = undefined;
		}
	}
	const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : {};
	return {
		status,
		code: text(error.code),
		message:
			text(error.message) ??
			(status ? `The request failed with HTTP status ${status}.` : 'The answer failed on the way.'),
		requestId: text(error.request_id),
	};
}

// The API takes tool call ids of 1 to 128 letters, digits, "_" and "-", and
// each id may be used once in a conversation. A history that another model
// wrote can break both rules, so an id is rewritten the same way on the
// message that makes the call and on the message that answers it.
class CallIds {
	private readonly used = new Set<string>();

	private readonly waiting = new Map<string, string[]>();

	private static clean(original: string): string {
		return original.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128) || 'call';
	}

	call(original: string | undefined): string {
		const key = original ?? '';
		const clean = CallIds.clean(key);
		let id = clean;
		for (let attempt = 2; this.used.has(id); attempt += 1) {
			const suffix = `_${attempt}`;
			id = clean.slice(0, 128 - suffix.length) + suffix;
		}
		this.used.add(id);
		this.waiting.set(key, [...(this.waiting.get(key) ?? []), id]);
		return id;
	}

	result(original: string | undefined): string {
		const key = original ?? '';
		return this.waiting.get(key)?.shift() ?? CallIds.clean(key);
	}
}

// An answer cut off at the output limit can leave half-written arguments in
// the history. The API refuses those, which would block every later request in
// the conversation, so they are sent as an empty object.
function toArguments(raw: string | undefined): string {
	try {
		if (isRecord(JSON.parse(raw ?? ''))) return raw as string;
	} catch {
		// Not JSON: handled below.
	}
	return '{}';
}

function textOf(message: Message, refuse: Refuse): string {
	const parts: string[] = [];
	for (const part of message.content) {
		if (part.type === 'text') parts.push(part.text);
		else if (part.type === 'file') {
			throw refuse(
				'Oathbreaker models read text only',
				'A message carries an image, audio or a file, and the Oathbreaker models read text only. Take it out of the message.',
			);
		}
	}
	return parts.join('');
}

function resultText(result: unknown): string {
	if (typeof result === 'string') return result;
	if (
		Array.isArray(result) &&
		result.length > 0 &&
		result.every((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string')
	) {
		return result.map((part: Json) => part.text as string).join('');
	}
	return JSON.stringify(result ?? '');
}

/** Write the conversation with only the message fields the API takes. */
export function toApiMessages(messages: Message[], refuse: Refuse = plainError): ApiMessage[] {
	const ids = new CallIds();
	const converted: ApiMessage[] = [];
	for (const message of messages) {
		if (message.role === 'tool') {
			for (const part of message.content) {
				if (part.type !== 'tool-result') continue;
				converted.push({
					role: 'tool',
					content: resultText(part.result),
					tool_call_id: ids.result(part.toolCallId),
				});
			}
			continue;
		}
		const said = textOf(message, refuse);
		if (message.role !== 'assistant') {
			converted.push({ role: message.role, content: said });
			continue;
		}
		const calls: ApiToolCall[] = [];
		const reasoning: string[] = [];
		for (const part of message.content) {
			if (part.type === 'reasoning') reasoning.push(part.text);
			else if (part.type === 'tool-call') {
				calls.push({
					id: ids.call(part.toolCallId),
					type: 'function',
					function: { name: part.toolName, arguments: toArguments(part.input) },
				});
			}
			// A call marked as invalid was never run, so it has no result. The API
			// wants a result for every call it is shown, so it is not shown this one.
		}
		if (!calls.length) {
			converted.push({ role: 'assistant', content: said });
			continue;
		}
		const withCalls: ApiMessage = { role: 'assistant', content: said || null, tool_calls: calls };
		// The API asks for the reasoning behind a tool call to be sent back with
		// it. Reasoning behind a plain answer is not sent again: it would be
		// charged as input on every turn.
		if (reasoning.length) withCalls.reasoning_content = reasoning.join('');
		converted.push(withCalls);
	}
	return converted;
}

/** Write the tools as plain function definitions. The API does not take strict tools. */
export function toApiTools(tools: Tool[], refuse: Refuse = plainError): Json[] {
	return tools.map((tool) => {
		if (tool.type !== 'function') {
			throw refuse(
				`Oathbreaker does not offer the built-in tool "${tool.name}"`,
				`The Oathbreaker API runs no tools of its own, such as "${tool.name}". Connect a tool node to the AI Agent instead.`,
			);
		}
		const definition: Json = { name: tool.name, parameters: getParametersJsonSchema(tool) };
		if (tool.description) definition.description = tool.description;
		return { type: 'function', function: definition };
	});
}

function toToolChoice(choice: unknown): unknown {
	if (choice === 'any' || choice === 'required') return 'required';
	if (choice === 'auto' || choice === 'none') return choice;
	if (typeof choice === 'string' && choice) return { type: 'function', function: { name: choice } };
	if (isRecord(choice) && isRecord(choice.function) && typeof choice.function.name === 'string') {
		return { type: 'function', function: { name: choice.function.name } };
	}
	return undefined;
}

function toFinishReason(reason: unknown): FinishReason {
	if (reason === 'stop' || reason === 'length') return reason;
	if (reason === 'tool_calls') return 'tool-calls';
	if (reason === 'content_filter') return 'content-filter';
	return 'other';
}

function toUsage(usage: unknown): TokenUsage | undefined {
	if (!isRecord(usage)) return undefined;
	const { prompt_tokens, completion_tokens, total_tokens } = usage as ApiUsage;
	const cached = (usage as ApiUsage).prompt_tokens_details?.cached_tokens;
	const reasoning = (usage as ApiUsage).completion_tokens_details?.reasoning_tokens;
	return {
		promptTokens: prompt_tokens ?? 0,
		completionTokens: completion_tokens ?? 0,
		totalTokens: total_tokens ?? (prompt_tokens ?? 0) + (completion_tokens ?? 0),
		inputTokenDetails: cached ? { cacheRead: cached } : {},
		outputTokenDetails: reasoning ? { reasoning } : {},
	};
}

// The API has no stop sequences, so the answer is cut at the first one after
// it arrives. The model still writes its whole answer, and the account pays
// for all of it.
function cutAt(said: string, stops: string[]): { text: string; found: boolean } {
	let first = -1;
	for (const stop of stops) {
		const index = said.indexOf(stop);
		if (index !== -1 && (first === -1 || index < first)) first = index;
	}
	return first === -1 ? { text: said, found: false } : { text: said.slice(0, first), found: true };
}

// A stop sequence can arrive split over several pieces of a stream, so text
// that could be the start of one is held back until the next piece settles it.
export class StreamCutter {
	found = false;

	private held = '';

	constructor(private readonly stops: string[]) {}

	/** Take the next piece of text and give back what is safe to pass on. */
	feed(piece: string): string {
		if (this.found) return '';
		const result = cutAt(this.held + piece, this.stops);
		this.found = result.found;
		if (this.found) {
			this.held = '';
			return result.text;
		}
		let hold = 0;
		for (const stop of this.stops) {
			for (let size = Math.min(stop.length - 1, result.text.length); size > hold; size -= 1) {
				if (result.text.endsWith(stop.slice(0, size))) {
					hold = size;
					break;
				}
			}
		}
		this.held = result.text.slice(result.text.length - hold);
		return result.text.slice(0, result.text.length - hold);
	}

	/** Give back the text still held when the stream ends without a stop sequence. */
	flush(): string {
		const held = this.held;
		this.held = '';
		return held;
	}
}

async function readAll(body: AsyncIterable<Uint8Array>): Promise<string> {
	const pieces: Uint8Array[] = [];
	for await (const piece of body) pieces.push(piece);
	return Buffer.concat(pieces).toString('utf8');
}

interface WrittenCall {
	id: string;
	name: string;
	arguments: string;
}

function isWhole(call: WrittenCall, finished: boolean): boolean {
	// A tool that takes nothing can come with no arguments at all. That only
	// counts as a whole call when the answer ran to its end.
	if (call.arguments.trim() === '') return finished;
	try {
		return isRecord(JSON.parse(call.arguments));
	} catch {
		return false;
	}
}

export class OathbreakerChatModel extends BaseChatModel<OathbreakerChatModelConfig> {
	private readonly url: string;

	constructor(
		modelId: string,
		private readonly requests: RequestConfig,
		config?: OathbreakerChatModelConfig,
	) {
		super('oathbreaker', modelId, config);
		this.url = `${(config?.baseURL || DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
	}

	private request(messages: Message[], stream: boolean, config?: OathbreakerChatModelConfig) {
		// The AI Agent and other nodes pass their own settings with each call,
		// under names this class does not declare, such as tool_choice.
		const merged = this.mergeConfig(config) as OathbreakerChatModelConfig & Json;
		const refuse: Refuse = (message, description) => this.requests.usageError(message, description);
		const body: Json = {
			model: this.modelId,
			messages: toApiMessages(messages, refuse),
			stream,
		};
		if (stream) body.stream_options = { include_usage: true };
		if (typeof merged.maxTokens === 'number' && merged.maxTokens >= 1) {
			body.max_tokens = Math.floor(merged.maxTokens);
		}
		if (typeof merged.temperature === 'number') body.temperature = merged.temperature;
		if (typeof merged.topP === 'number') body.top_p = merged.topP;
		if (merged.reasoningEffort) body.reasoning_effort = merged.reasoningEffort;
		// The API refuses a tool choice that comes without tools.
		if (this.tools.length) {
			body.tools = toApiTools(this.tools, refuse);
			const choice = toToolChoice(merged.tool_choice);
			if (choice !== undefined) body.tool_choice = choice;
			if (typeof merged.parallel_tool_calls === 'boolean') {
				body.parallel_tool_calls = merged.parallel_tool_calls;
			}
		}
		const stops = (merged.stopSequences ?? []).filter(
			(stop) => typeof stop === 'string' && stop !== '',
		);
		return { body, stops };
	}

	// A proxy or a captive portal between n8n and the API can answer in the API's
	// place. That must not pass for an empty answer from the model.
	private unreadable(): Error {
		return this.requests.usageError(
			'The answer did not come in the form the Oathbreaker API uses',
			'The answer did not come in the form the Oathbreaker API uses. Check the Base URL in the Oathbreaker credential, and whether something between n8n and the API answers in its place.',
		);
	}

	// The API reference says never to run an incomplete tool call. A call is
	// incomplete when the answer stopped before its arguments were all written,
	// which happens when the answer reaches its token limit. n8n would otherwise
	// run such a call with no arguments at all.
	private wholeCalls(calls: WrittenCall[], finishReason: FinishReason): WrittenCall[] {
		const finished = finishReason === 'tool-calls' || finishReason === 'stop';
		if (calls.every((call) => isWhole(call, finished))) {
			return calls.map((call, index) => ({
				// n8n tells calls apart by their ids, so each call needs one.
				id: call.id || `call_${index}`,
				name: call.name,
				arguments: call.arguments.trim() || '{}',
			}));
		}
		if (finishReason === 'length') {
			throw this.requests.usageError(
				'The answer reached its token limit in the middle of a tool call, so the tool was not run',
				'The model reached its token limit while it was writing a tool call, so the tool was not run. Raise "Maximum Number of Tokens" in the Oathbreaker Chat Model node, or lower "Reasoning Effort": reasoning counts towards the same limit.',
			);
		}
		throw this.requests.usageError(
			'The model wrote a tool call that cannot be read, so the tool was not run',
			'The model wrote a tool call whose arguments are not a JSON object, so the tool was not run.',
		);
	}

	async generate(
		messages: Message[],
		config?: OathbreakerChatModelConfig,
	): Promise<GenerateResult> {
		const { body, stops } = this.request(messages, false, config);
		const response = await this.requests.httpRequest(this.url, body);
		if (response.status >= 400) {
			throw this.requests.apiError(toFailure(response.status, response.body));
		}

		const raw = isRecord(response.body) ? response.body : {};
		const choice = Array.isArray(raw.choices) ? raw.choices[0] : undefined;
		if (!isRecord(choice) || !isRecord(choice.message)) throw this.unreadable();
		const answer = choice.message;
		let said = typeof answer.content === 'string' ? answer.content : '';
		let apiFinishReason = choice.finish_reason;
		let finishReason = toFinishReason(apiFinishReason);
		let calls: WrittenCall[] = [];
		for (const call of Array.isArray(answer.tool_calls) ? answer.tool_calls : []) {
			const fn = isRecord(call) && isRecord(call.function) ? call.function : {};
			const name = text(fn.name);
			if (!isRecord(call) || !name) continue;
			calls.push({
				id: text(call.id) ?? '',
				name,
				arguments: typeof fn.arguments === 'string' ? fn.arguments : '',
			});
		}
		if (stops.length) {
			const result = cutAt(said, stops);
			if (result.found) {
				// Had the model stopped there, it would not have gone on to call tools.
				said = result.text;
				calls = [];
				apiFinishReason = 'stop';
				finishReason = 'stop';
			}
		}
		calls = this.wholeCalls(calls, finishReason);
		const reasoning = text(answer.reasoning_content) ?? text(answer.reasoning);

		const content: MessageContent[] = [];
		// Reasoning stays on a message that calls tools, so that it can be sent
		// back with the call. It is left off a plain answer, which is what the
		// workflow shows.
		if (reasoning && calls.length) content.push({ type: 'reasoning', text: reasoning });
		for (const call of calls) {
			content.push({
				type: 'tool-call',
				toolCallId: call.id,
				toolName: call.name,
				input: call.arguments,
			});
		}
		content.push({ type: 'text', text: said });

		const id = text(raw.id);
		return {
			id,
			finishReason,
			usage: toUsage(raw.usage),
			message: { role: 'assistant', content, id },
			rawResponse: raw,
			providerMetadata: {
				model_provider: 'oathbreaker',
				model_name: raw.model,
				finish_reason: apiFinishReason,
				...(reasoning ? { reasoning_content: reasoning } : {}),
			},
		};
	}

	async *stream(
		messages: Message[],
		config?: OathbreakerChatModelConfig,
	): AsyncIterable<StreamChunk> {
		const { body, stops } = this.request(messages, true, config);
		const response = await this.requests.openStream(this.url, body);
		if (response.status >= 400) {
			throw this.requests.apiError(toFailure(response.status, await readAll(response.body)));
		}

		const cutter = stops.length ? new StreamCutter(stops) : undefined;
		const calls: WrittenCall[] = [];
		let reasoning = '';
		let answered = false;
		let finishReason: FinishReason = 'other';
		let usage: TokenUsage | undefined;

		// The stream is read to its end even after a stop sequence. Closing it
		// early would cancel a request that is still charged.
		for await (const event of parseSSEStream(response.body as AsyncIterableIterator<Uint8Array>)) {
			if (!event.data || event.data === '[DONE]') continue;
			let chunk: unknown;
			try {
				chunk = JSON.parse(event.data);
			} catch {
				// A line that is not JSON carries nothing to pass on.
				continue;
			}
			if (!isRecord(chunk)) continue;
			// A stream that started well can still fail. The API then says why
			// in the stream itself.
			if (isRecord(chunk.error)) throw this.requests.apiError(toFailure(undefined, chunk));
			usage = toUsage(chunk.usage) ?? usage;
			const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
			if (!isRecord(choice)) continue;
			answered = true;
			const delta = isRecord(choice.delta) ? choice.delta : {};

			const thought = text(delta.reasoning_content) ?? text(delta.reasoning);
			if (thought && !cutter?.found) reasoning += thought;
			if (typeof delta.content === 'string' && delta.content) {
				const passed = cutter ? cutter.feed(delta.content) : delta.content;
				if (passed) yield { type: 'text-delta', delta: passed };
			}
			if (Array.isArray(delta.tool_calls) && !cutter?.found) {
				for (const part of delta.tool_calls) {
					if (!isRecord(part)) continue;
					const index = typeof part.index === 'number' ? part.index : Math.max(calls.length - 1, 0);
					const call = (calls[index] ??= { id: '', name: '', arguments: '' });
					const fn = isRecord(part.function) ? part.function : {};
					// The id and the name come whole, the arguments in pieces.
					call.id = text(part.id) ?? call.id;
					call.name = text(fn.name) ?? call.name;
					if (typeof fn.arguments === 'string') call.arguments += fn.arguments;
				}
			}
			if (choice.finish_reason) finishReason = toFinishReason(choice.finish_reason);
		}

		if (!answered) throw this.unreadable();
		if (cutter?.found) {
			// Had the model stopped there, it would not have gone on to call tools.
			finishReason = 'stop';
		} else {
			// Text held back in case it began a stop sequence, which it did not.
			const held = cutter?.flush();
			if (held) yield { type: 'text-delta', delta: held };
			const made = this.wholeCalls(
				calls.filter((call) => call?.name),
				finishReason,
			);
			// Reasoning is passed on with tool calls only: it can then be sent back
			// with them, and it stays out of the answer the workflow shows.
			if (reasoning && made.length) {
				yield { type: 'content', content: { type: 'reasoning', text: reasoning } };
			}
			// Each call is passed on whole, once the stream has ended. Whoever reads
			// the stream then has no pieces to match up, and no half-written call.
			for (const call of made) {
				yield {
					type: 'tool-call-delta',
					id: call.id,
					name: call.name,
					argumentsDelta: call.arguments,
				};
			}
		}
		yield { type: 'finish', finishReason, usage };
	}
}
