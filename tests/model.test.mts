/**
 * How a conversation is written for the API, checked without sending anything.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	StreamCutter,
	toApiMessages,
	toApiTools,
	toFailure,
} from '../nodes/LmChatOathbreaker/model.ts';
import { Refused, check } from './mock-api.mts';

const text = (value: string) => [{ type: 'text' as const, text: value }];

/** The stand-in's verdict on a conversation. */
function accepted(messages: unknown[]): true | string {
	try {
		check({ model: 'oathbreaker-glm-5.3', messages });
		return true;
	} catch (problem) {
		if (problem instanceof Refused) return problem.message;
		throw problem;
	}
}

test('only the role and the text of a message are sent', () => {
	const messages = toApiMessages([
		{ role: 'system', content: text('Be brief.'), name: 'rules', id: 'm1' },
		{ role: 'user', content: [...text('Hel'), ...text('lo')], name: 'Ada', id: 'm2' },
		{ role: 'assistant', content: text('Hi.'), name: 'Helper', id: 'm3' },
	]);
	assert.deepEqual(messages, [
		{ role: 'system', content: 'Be brief.' },
		{ role: 'user', content: 'Hello' },
		{ role: 'assistant', content: 'Hi.' },
	]);
	assert.equal(accepted(messages), true);
});

test('reasoning is sent back with a tool call and left off a plain answer', () => {
	const messages = toApiMessages([
		{ role: 'user', content: text('Weather?') },
		{
			role: 'assistant',
			content: [
				{ type: 'reasoning', text: 'I should look it up.' },
				{ type: 'text', text: '' },
				{
					type: 'tool-call',
					toolCallId: 'call_1',
					toolName: 'get_weather',
					input: '{"city":"Paris"}',
				},
			],
		},
		{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call_1', result: 'Sunny' }] },
		{
			role: 'assistant',
			content: [
				{ type: 'reasoning', text: 'Now I can answer.' },
				{ type: 'text', text: 'It is sunny.' },
			],
		},
	]);
	assert.deepEqual(messages.slice(1), [
		{
			role: 'assistant',
			content: null,
			tool_calls: [
				{
					id: 'call_1',
					type: 'function',
					function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
				},
			],
			reasoning_content: 'I should look it up.',
		},
		{ role: 'tool', content: 'Sunny', tool_call_id: 'call_1' },
		{ role: 'assistant', content: 'It is sunny.' },
	]);
	assert.equal(accepted(messages), true);
});

test('tool call ids the API would refuse are rewritten the same way on the call and on its result', () => {
	const call = (id: string | undefined) => ({
		role: 'assistant' as const,
		content: [{ type: 'tool-call' as const, toolCallId: id, toolName: 'lookup', input: '{}' }],
	});
	const result = (id: string, value: string) => ({
		role: 'tool' as const,
		content: [{ type: 'tool-result' as const, toolCallId: id, result: value }],
	});
	const long = 'x'.repeat(200);
	const messages = toApiMessages([
		{ role: 'user', content: text('Go.') },
		call('toolu:01/A'),
		result('toolu:01/A', 'first'),
		// Another model reused an id, which the API allows once in a conversation.
		call('toolu:01/A'),
		result('toolu:01/A', 'second'),
		call(long),
		result(long, 'third'),
		call(undefined),
	]);
	const ids = messages
		.filter((message) => message.tool_calls)
		.map((message) => message.tool_calls![0].id);
	assert.deepEqual(ids, ['toolu_01_A', 'toolu_01_A_2', 'x'.repeat(128), 'call']);
	assert.deepEqual(
		messages.filter((message) => message.role === 'tool').map((message) => message.tool_call_id),
		['toolu_01_A', 'toolu_01_A_2', 'x'.repeat(128)],
	);
	assert.equal(accepted(messages), true);
});

test('arguments that are not a JSON object are sent as an empty object', () => {
	const messages = toApiMessages([
		{ role: 'user', content: text('Go.') },
		{
			role: 'assistant',
			content: [
				{ type: 'tool-call', toolCallId: 'a', toolName: 'lookup', input: '{"city": "Par' },
				{ type: 'tool-call', toolCallId: 'b', toolName: 'lookup', input: '"Paris"' },
				{ type: 'tool-call', toolCallId: 'c', toolName: 'lookup', input: '' },
			],
		},
		{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', result: '1' }] },
		{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'b', result: '2' }] },
		{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c', result: '3' }] },
	]);
	assert.deepEqual(
		messages[1].tool_calls!.map((call) => call.function.arguments),
		['{}', '{}', '{}'],
	);
	assert.equal(accepted(messages), true);
});

test('a tool result is sent as text, whatever shape it came in', () => {
	const result = (value: unknown) => ({
		role: 'tool' as const,
		content: [{ type: 'tool-result' as const, toolCallId: 'a', result: value }],
	});
	const sent = (value: unknown) => toApiMessages([result(value)])[0].content;
	assert.equal(sent('plain'), 'plain');
	assert.equal(
		sent([
			{ type: 'text', text: 'in ' },
			{ type: 'text', text: 'parts' },
		]),
		'in parts',
	);
	assert.equal(sent({ temperature: 21 }), '{"temperature":21}');
	assert.equal(sent([1, 2]), '[1,2]');
	assert.equal(sent(undefined), '""');
});

test('a call that was marked invalid, and so never run, is not shown to the API', () => {
	const messages = toApiMessages([
		{ role: 'user', content: text('Go.') },
		{
			role: 'assistant',
			content: [
				{
					type: 'invalid-tool-call',
					toolCallId: 'a',
					name: 'lookup',
					args: '{"city": "Par',
					error: 'cut off',
				},
				{ type: 'text', text: 'I could not finish.' },
			],
		},
		{ role: 'user', content: text('Try again.') },
	]);
	assert.deepEqual(messages[1], { role: 'assistant', content: 'I could not finish.' });
	assert.equal(accepted(messages), true);
});

test('files and built-in tools are refused here, with a reason', () => {
	assert.throws(
		() =>
			toApiMessages([
				{ role: 'user', content: [{ type: 'file', mediaType: 'image/png', data: 'AAAA' }] },
			]),
		/sends text only/,
	);
	assert.throws(
		() => toApiTools([{ type: 'provider', name: 'web_search' }]),
		/built-in tool "web_search"/,
	);
});

test('tools are written as plain function definitions', () => {
	const parameters = {
		type: 'object' as const,
		properties: { city: { type: 'string' as const } },
		required: ['city'],
	};
	assert.deepEqual(
		toApiTools([
			{
				type: 'function',
				name: 'get_weather',
				description: 'Look up the weather',
				inputSchema: parameters,
				strict: true,
			},
			{ type: 'function', name: 'ping', inputSchema: { type: 'object', properties: {} } },
		]),
		[
			{
				type: 'function',
				function: { name: 'get_weather', parameters, description: 'Look up the weather' },
			},
			{
				type: 'function',
				function: { name: 'ping', parameters: { type: 'object', properties: {} } },
			},
		],
	);
});

test("the API's reason is read from its error body, in whatever form the body arrives", () => {
	const error = {
		type: 'invalid_request_error',
		code: 'unknown_model',
		message: 'Use a model from GET /v1/models.',
		request_id: 'r-1',
	};
	const expected = {
		status: 400,
		code: 'unknown_model',
		message: 'Use a model from GET /v1/models.',
		requestId: 'r-1',
	};
	assert.deepEqual(toFailure(400, { error }), expected);
	assert.deepEqual(toFailure(400, JSON.stringify({ error })), expected);
	// Something between n8n and the API answered instead, with a page.
	assert.deepEqual(toFailure(502, '<html>Bad gateway</html>'), {
		status: 502,
		code: undefined,
		message: 'The request failed with HTTP status 502.',
		requestId: undefined,
	});
	assert.equal(toFailure(undefined, {}).message, 'The answer failed on the way.');
});

test('a stream is cut at a stop sequence, even one that arrives in pieces', () => {
	const run = (pieces: string[], stops: string[]) => {
		const cutter = new StreamCutter(stops);
		const passed = pieces.map((piece) => cutter.feed(piece));
		return { passed, held: cutter.flush(), found: cutter.found };
	};

	assert.deepEqual(run(['one ', 'EN', 'D two'], ['END']), {
		passed: ['one ', '', ''],
		held: '',
		found: true,
	});
	assert.deepEqual(run(['one E', 'N', 'D', ' two'], ['END']), {
		passed: ['one ', '', '', ''],
		held: '',
		found: true,
	});
	// What only looked like the start of a stop sequence is passed on later.
	assert.deepEqual(run(['one E', 'N two'], ['END']), {
		passed: ['one ', 'EN two'],
		held: '',
		found: false,
	});
	// At the end of the stream, what is still held is given back.
	assert.deepEqual(run(['one EN'], ['END']), { passed: ['one '], held: 'EN', found: false });
	// The earliest of several stop sequences wins.
	assert.deepEqual(run(['a STOP b END c'], ['END', 'STOP']), {
		passed: ['a '],
		held: '',
		found: true,
	});
	// Nothing passes after the cut.
	assert.deepEqual(run(['a END', ' b', ' c'], ['END']), {
		passed: ['a ', '', ''],
		held: '',
		found: true,
	});
});
