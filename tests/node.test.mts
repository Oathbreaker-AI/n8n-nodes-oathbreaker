/**
 * The node, run the way the AI Agent runs it, against the local stand-in.
 *
 * The stand-in refuses what the API refuses, so a test that gets an answer has
 * also shown that the request was one the API takes.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import packageJson from '../package.json' with { type: 'json' };
import { LmChatOathbreaker } from '../nodes/LmChatOathbreaker/LmChatOathbreaker.node.ts';
import {
	AIMessage,
	HumanMessage,
	SystemMessage,
	ToolMessage,
	collect,
	reasoningOf,
	supply,
	textOf,
	weatherTool,
	withApi,
} from './helpers.mts';
import { NO_CREDIT_KEY, RATE_LIMITED_KEY, REASONING } from './mock-api.mts';

const say = (text: string) => [new HumanMessage(`Reply with exactly: ${text}`)];

test('the node describes itself as a chat model for the AI nodes', () => {
	const { description } = new LmChatOathbreaker();
	assert.equal(description.name, 'lmChatOathbreaker');
	assert.equal(description.displayName, 'Oathbreaker Chat Model');
	assert.deepEqual(description.inputs, []);
	assert.deepEqual(description.outputs, ['ai_languageModel']);
	assert.deepEqual(description.credentials, [{ name: 'oathbreakerApi', required: true }]);
	assert.deepEqual(description.codex?.categories, ['AI']);
	assert.deepEqual(description.codex?.subcategories?.AI, ['Language Models', 'Root Nodes']);
	const [model, options] = description.properties;
	assert.equal(model.name, 'model');
	assert.equal(model.default, 'oathbreaker-glm-5.3');
	assert.deepEqual(
		(options.options as Array<{ name: string }>).map((option) => option.name),
		['maxTokens', 'reasoningEffort', 'temperature', 'topP'],
	);
});

test('a question gets an answer, and the request holds only what the API takes', async () => {
	await withApi(async (api) => {
		const { model, helperCalls } = await supply(api);
		const answer = await model.invoke(say('pong'));

		assert.equal(textOf(answer), 'pong');
		assert.deepEqual(api.completions, [
			{
				model: 'oathbreaker-glm-5.3',
				messages: [{ role: 'user', content: 'Reply with exactly: pong' }],
				stream: false,
			},
		]);
		assert.equal(api.last.headers.authorization, `Bearer ${api.key}`);
		assert.equal(api.last.headers['user-agent'], `n8n-nodes-oathbreaker/${packageJson.version}`);

		// n8n stops a request after five minutes unless told otherwise, and throws
		// on an error status before the node can read the API's reason.
		const [call] = helperCalls;
		assert.equal(call.method, 'POST');
		assert.equal(call.url, `${api.baseUrl}/chat/completions`);
		assert.equal(call.timeout, 650_000);
		assert.equal(call.ignoreHttpStatusErrors, true);
		assert.equal(call.returnFullResponse, true);
	});
});

test('the answer carries the token counts and the name of the model', async () => {
	await withApi(async (api) => {
		const { model, outputs } = await supply(api);
		const answer = await model.invoke(say('pong'));

		assert.ok(answer.usage_metadata.input_tokens > 0);
		assert.ok(answer.usage_metadata.output_tokens > 0);
		assert.equal(
			answer.usage_metadata.total_tokens,
			answer.usage_metadata.input_tokens + answer.usage_metadata.output_tokens,
		);
		assert.ok(answer.usage_metadata.output_token_details.reasoning > 0);
		assert.equal(answer.response_metadata.model_provider, 'oathbreaker');
		assert.equal(answer.response_metadata.model_name, 'oathbreaker-glm-5.3');
		assert.equal(answer.response_metadata.finish_reason, 'stop');
		// The reasoning is kept beside the answer, not in it.
		assert.equal(answer.response_metadata.reasoning_content, REASONING);
		assert.equal(reasoningOf(answer), '');

		// What n8n shows as the node's output: the text and the counts the API gave.
		const [[[shown]]] = outputs;
		assert.equal(shown.json.response.generations[0][0].text, 'pong');
		assert.equal(shown.json.tokenUsage.promptTokens, answer.usage_metadata.input_tokens);
		assert.equal(shown.json.tokenUsage.completionTokens, answer.usage_metadata.output_tokens);
	});
});

test("the node's options become request fields, and nothing is sent for an option left out", async () => {
	await withApi(async (api) => {
		const { model } = await supply(api, {
			model: 'oathbreaker-kimi-k3.1-pro',
			options: { maxTokens: 2048, reasoningEffort: 'high', temperature: 0.2, topP: 0.9 },
		});
		await model.invoke(say('pong'));

		assert.deepEqual(api.completions[0], {
			model: 'oathbreaker-kimi-k3.1-pro',
			messages: [{ role: 'user', content: 'Reply with exactly: pong' }],
			stream: false,
			max_tokens: 2048,
			temperature: 0.2,
			top_p: 0.9,
			reasoning_effort: 'high',
		});
	});
});

test('a conversation is sent with roles and text only', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		await model.invoke([
			new SystemMessage('Be brief.'),
			new HumanMessage({ content: 'Hello', name: 'Ada' }),
			new AIMessage({
				content: 'Hi.',
				name: 'Helper',
				additional_kwargs: { reasoning_content: 'x' },
			}),
			new HumanMessage({
				content: [
					{ type: 'text', text: 'Reply with exactly: ' },
					{ type: 'text', text: 'done' },
				],
			}),
		]);

		assert.deepEqual(api.completions[0].messages, [
			{ role: 'system', content: 'Be brief.' },
			{ role: 'user', content: 'Hello' },
			{ role: 'assistant', content: 'Hi.' },
			{ role: 'user', content: 'Reply with exactly: done' },
		]);
	});
});

test('a tool call comes back whole, and its result can be sent on', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const withTools = model.bindTools([weatherTool()]);
		const question = new HumanMessage('[[tool]] What is the weather in Paris?');
		const first = await withTools.invoke([question]);

		assert.equal(first.tool_calls.length, 1);
		assert.equal(first.tool_calls[0].name, 'get_weather');
		assert.deepEqual(first.tool_calls[0].args, { city: 'test' });
		assert.equal(first.response_metadata.finish_reason, 'tool_calls');
		// The reasoning stays on a message that calls a tool.
		assert.equal(reasoningOf(first), REASONING);

		const tools = api.completions[0].tools;
		assert.equal(tools.length, 1);
		assert.equal(tools[0].type, 'function');
		assert.equal(tools[0].function.name, 'get_weather');
		assert.equal(tools[0].function.description, 'Look up the weather in a city');
		assert.equal(tools[0].function.parameters.type, 'object');
		assert.deepEqual(tools[0].function.parameters.required, ['city']);
		assert.ok(!('strict' in tools[0].function));
		assert.ok(!('tool_choice' in api.completions[0]));

		const result = new ToolMessage({
			content: 'Sunny in Paris',
			tool_call_id: first.tool_calls[0].id,
			name: 'get_weather',
		});
		const second = await withTools.invoke([question, first, result]);

		assert.equal(textOf(second), 'Tool result received: Sunny in Paris');
		const [, assistant, toolResult] = api.completions[1].messages;
		assert.deepEqual(assistant, {
			role: 'assistant',
			content: null,
			tool_calls: [
				{
					id: first.tool_calls[0].id,
					type: 'function',
					function: { name: 'get_weather', arguments: '{"city":"test"}' },
				},
			],
			// The API asks for the reasoning behind a tool call to be sent back with it.
			reasoning_content: REASONING,
		});
		assert.deepEqual(toolResult, {
			role: 'tool',
			content: 'Sunny in Paris',
			tool_call_id: first.tool_calls[0].id,
		});
	});
});

test('two tool calls in one answer are both passed on and both answered', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const withTools = model.bindTools([weatherTool()]);
		const question = new HumanMessage('[[two]] Compare the weather in two cities.');
		const first = await withTools.invoke([question]);
		assert.equal(first.tool_calls.length, 2);
		assert.notEqual(first.tool_calls[0].id, first.tool_calls[1].id);

		const results = first.tool_calls.map(
			(call: any, index: number) =>
				new ToolMessage({ content: `Result ${index}`, tool_call_id: call.id }),
		);
		const second = await withTools.invoke([question, first, ...results]);
		assert.equal(textOf(second), 'Tool result received: Result 1');
	});
});

test("a tool choice is sent only with tools, in the API's own words", async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const question = [new HumanMessage('What is the weather in Paris?')];

		// "any" is LangChain's word for what the API calls "required".
		const forced = await model.bindTools([weatherTool()], { tool_choice: 'any' }).invoke(question);
		assert.equal(api.completions[0].tool_choice, 'required');
		assert.equal(forced.tool_calls.length, 1);

		await model.bindTools([weatherTool()], { tool_choice: 'get_weather' }).invoke(question);
		assert.deepEqual(api.completions[1].tool_choice, {
			type: 'function',
			function: { name: 'get_weather' },
		});

		await model
			.bindTools([weatherTool()], { tool_choice: 'auto', parallel_tool_calls: false })
			.invoke(question);
		assert.equal(api.completions[2].tool_choice, 'auto');
		assert.equal(api.completions[2].parallel_tool_calls, false);

		// The API refuses a tool choice that comes without tools.
		await model.withConfig({ tool_choice: 'auto' }).invoke(question);
		assert.ok(!('tool_choice' in api.completions[3]));
		assert.ok(!('tools' in api.completions[3]));
	});
});

test('a streamed answer arrives in pieces, with the token counts at the end', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const { message, chunks } = await collect(await model.stream(say('streaming works')));

		assert.equal(textOf(message), 'streaming works');
		assert.ok(chunks.filter((chunk) => textOf(chunk) !== '').length > 1);
		assert.ok(message.usage_metadata.input_tokens > 0);
		assert.ok(message.usage_metadata.output_tokens > 0);
		assert.equal(message.response_metadata.finish_reason, 'stop');
		assert.equal(reasoningOf(message), '');
		assert.deepEqual(api.completions[0], {
			model: 'oathbreaker-glm-5.3',
			messages: [{ role: 'user', content: 'Reply with exactly: streaming works' }],
			stream: true,
			stream_options: { include_usage: true },
		});
	});
});

test('a streamed tool call is passed on whole, and its result can be sent on', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const withTools = model.bindTools([weatherTool()]);
		const question = new HumanMessage('[[tool]] What is the weather in Paris?');
		const { message: first } = await collect(await withTools.stream([question]));

		assert.equal(first.tool_calls.length, 1);
		assert.equal(first.tool_calls[0].name, 'get_weather');
		assert.deepEqual(first.tool_calls[0].args, { city: 'test' });
		assert.equal(first.response_metadata.finish_reason, 'tool-calls');
		assert.equal(reasoningOf(first), REASONING);

		const result = new ToolMessage({
			content: 'Sunny in Paris',
			tool_call_id: first.tool_calls[0].id,
		});
		const { message: second } = await collect(await withTools.stream([question, first, result]));

		assert.equal(textOf(second), 'Tool result received: Sunny in Paris');
		const assistant = api.completions[1].messages[1];
		assert.equal(assistant.tool_calls[0].id, first.tool_calls[0].id);
		assert.equal(assistant.tool_calls[0].function.arguments, '{"city":"test"}');
		assert.equal(assistant.reasoning_content, REASONING);
	});
});

test('two streamed tool calls stay apart', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const withTools = model.bindTools([weatherTool()]);
		const { message } = await collect(
			await withTools.stream([new HumanMessage('[[two]] Compare the weather in two cities.')]),
		);
		assert.equal(message.tool_calls.length, 2);
		assert.deepEqual(
			message.tool_calls.map((call: any) => call.args),
			[{ city: 'test' }, { city: 'test' }],
		);
		assert.notEqual(message.tool_calls[0].id, message.tool_calls[1].id);
	});
});

test('a stop sequence cuts the answer here, because the API has none', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const answer = await model.invoke(say('one END two'), { stop: ['END'] });
		assert.equal(textOf(answer), 'one ');
		assert.equal(answer.response_metadata.finish_reason, 'stop');
		assert.ok(!('stop' in api.completions[0]));

		// In a stream the stop sequence arrives split over several pieces.
		const { message, chunks } = await collect(
			await model.stream(say('one END two'), { stop: ['END'] }),
		);
		assert.equal(textOf(message), 'one ');
		assert.ok(chunks.every((chunk) => !textOf(chunk).includes('E')));
		assert.ok(!('stop' in api.completions[1]));

		// Text that only looked like the start of a stop sequence is not lost.
		const { message: whole } = await collect(
			await model.stream(say('one EN two'), { stop: ['END'] }),
		);
		assert.equal(textOf(whole), 'one EN two');
	});
});

test('an answer cut off inside a tool call is an error, and the tool is not run', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const withTools = model.bindTools([weatherTool()]);
		const question = [new HumanMessage('[[cut]] What is the weather in Paris?')];
		const expected = (error: any) => {
			assert.equal(error.constructor.name, 'NodeOperationError');
			assert.equal(
				error.message,
				'The answer reached its token limit in the middle of a tool call, so the tool was not run',
			);
			// The description has to make sense without the message.
			assert.match(
				error.description,
				/^The model reached its token limit while it was writing a tool call/,
			);
			assert.match(error.description, /Maximum Number of Tokens/);
			return true;
		};

		await assert.rejects(async () => await withTools.invoke(question), expected);
		await assert.rejects(async () => await collect(await withTools.stream(question)), expected);
	});
});

test('an answer that ends at the token limit without a tool call is returned as it is', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const answer = await model.invoke([new HumanMessage('[[length]]')]);
		assert.equal(textOf(answer), '');
		assert.equal(answer.response_metadata.finish_reason, 'length');
	});
});

test("a refused request fails with the API's own reason", async () => {
	await withApi(async (api) => {
		const cases: Array<[string, string, string, string]> = [
			['not-a-key', '401', 'Provide a valid Oathbreaker API key.', 'invalid_api_key'],
			[NO_CREDIT_KEY, '402', 'Add credit to continue.', 'insufficient_credit'],
			[RATE_LIMITED_KEY, '429', 'Too many requests. Try again shortly.', 'request_limit'],
		];
		for (const [apiKey, status, message, code] of cases) {
			const { model } = await supply(api, { apiKey });
			const expected = (error: any) => {
				assert.equal(error.constructor.name, 'NodeApiError');
				assert.equal(error.httpCode, status);
				// Where n8n streams an answer, the description is all that the
				// person who asked gets to see, so the whole reason is in it.
				assert.ok(error.description.startsWith(`${message} Error code: ${code}. Request ID: `));
				assert.match(error.description, / Request ID: [0-9a-f-]{36}\.$/);
				// The message is the one n8n writes for the status.
				assert.notEqual(error.message, '');
				assert.notEqual(error.message, error.description);
				return true;
			};
			await assert.rejects(async () => await model.invoke(say('pong')), expected);
			// In a stream the reason arrives as the body of the stream.
			await assert.rejects(async () => await collect(await model.stream(say('pong'))), expected);
		}

		const { model } = await supply(api);
		await assert.rejects(
			async () => await model.invoke([new HumanMessage('[[context]] A very long message.')]),
			(error: any) => {
				assert.equal(error.httpCode, '400');
				assert.equal(error.message, 'Bad request - please check your parameters');
				assert.match(
					error.description,
					/^This request exceeds the maximum context length for this model\. Error code: context_limit\. /,
				);
				return true;
			},
		);
	});
});

test('a request that fails is sent once, not again and again', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		await assert.rejects(
			async () => await model.invoke([new HumanMessage('[[down]]')]),
			(error: any) => {
				assert.equal(error.httpCode, '503');
				assert.match(
					error.description,
					/^The model is temporarily unavailable\. Error code: model_unavailable\. /,
				);
				return true;
			},
		);
		assert.equal(api.completions.length, 1);

		await assert.rejects(
			async () => await collect(await model.stream([new HumanMessage('[[down]]')])),
		);
		assert.equal(api.completions.length, 2);
	});
});

test('a stream that fails after it has started says why', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const seen: string[] = [];
		await assert.rejects(
			async () => {
				for await (const chunk of await model.stream([new HumanMessage('[[interrupted]]')])) {
					seen.push(textOf(chunk));
				}
			},
			(error: any) => {
				assert.equal(error.constructor.name, 'NodeApiError');
				assert.equal(error.message, 'The Oathbreaker API stopped in the middle of an answer');
				assert.match(
					error.description,
					/^The response was interrupted\. Error code: response_interrupted\. Request ID: /,
				);
				// The HTTP status was 200, so no status is given as the cause.
				assert.equal(error.httpCode, null);
				return true;
			},
		);
		assert.equal(seen.join(''), 'This ');
		assert.equal(api.completions.length, 1);
	});
});

test("an answer that is not the API's is an error, not an empty answer", async () => {
	const answer = (body: unknown) => async () => {
		const context = {
			getNode: () => ({
				name: 'Oathbreaker Chat Model',
				type: 'x',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			}),
			getCredentials: async () => ({ apiKey: 'unused', url: 'http://127.0.0.1:9/v1' }),
			getNodeParameter: (name: string, _item: number, fallback?: unknown) =>
				name === 'model' ? 'oathbreaker-glm-5.3' : fallback,
			addInputData: () => ({ index: 0 }),
			addOutputData: () => {},
			logAiEvent: () => {},
			logger: { debug() {} },
			helpers: {
				async httpRequestWithAuthentication(_type: string, options: { encoding?: string }) {
					const stream = (async function* () {
						yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
					})();
					return { statusCode: 200, body: options.encoding === 'stream' ? stream : body };
				},
			},
		};
		const { response } = await new LmChatOathbreaker().supplyData.call(context as any, 0);
		return response as any;
	};
	const expected = (error: any) => {
		assert.equal(error.constructor.name, 'NodeOperationError');
		assert.equal(error.message, 'The answer did not come in the form the Oathbreaker API uses');
		assert.match(error.description, /Check the Base URL in the Oathbreaker credential/);
		return true;
	};
	for (const body of ['<html>Sign in to the network</html>', {}, { choices: [] }]) {
		const model = await answer(body)();
		await assert.rejects(async () => await model.invoke(say('pong')), expected);
		await assert.rejects(async () => await collect(await model.stream(say('pong'))), expected);
	}
});

test('an image is refused before anything is sent', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api);
		const message = new HumanMessage({
			content: [
				{ type: 'text', text: 'What is in this picture?' },
				{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
			],
		});
		await assert.rejects(
			async () => await model.invoke([message]),
			(error: any) => {
				assert.equal(error.constructor.name, 'NodeOperationError');
				assert.equal(error.message, 'Oathbreaker models read text only');
				assert.match(error.description, /Take it out of the message/);
				return true;
			},
		);
		assert.equal(api.requests.length, 0);
	});
});

test('a key pasted with a line break at its end still works', async () => {
	await withApi(async (api) => {
		const { model } = await supply(api, { apiKey: `  ${api.key}\n` });
		assert.equal(textOf(await model.invoke(say('pong'))), 'pong');
		assert.equal(api.last.headers.authorization, `Bearer ${api.key}`);
	});
});

test('the address in the credential is used, with or without a slash at its end', async () => {
	await withApi(async (api) => {
		const { model, helperCalls } = await supply(api, { url: `${api.baseUrl}/` });
		await model.invoke(say('pong'));
		assert.equal(helperCalls[0].url, `${api.baseUrl}/chat/completions`);
	});
});

test("an empty address in the credential means the API's own address", async () => {
	const sent: string[] = [];
	const context = {
		getNode: () => ({
			name: 'Oathbreaker Chat Model',
			type: 'x',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getCredentials: async () => ({ apiKey: 'unused', url: '' }),
		getNodeParameter: (name: string, _item: number, fallback?: unknown) =>
			name === 'model' ? 'oathbreaker-glm-5.3' : fallback,
		addInputData: () => ({ index: 0 }),
		addOutputData: () => {},
		logAiEvent: () => {},
		logger: { debug() {} },
		helpers: {
			async httpRequestWithAuthentication(_type: string, options: { url: string }) {
				sent.push(options.url);
				return {
					statusCode: 200,
					body: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] },
				};
			},
		},
	};
	const { response } = await new LmChatOathbreaker().supplyData.call(context as any, 0);
	await (response as any).invoke(say('pong'));
	assert.deepEqual(sent, ['https://oathbreaker.ai/v1/chat/completions']);
});
