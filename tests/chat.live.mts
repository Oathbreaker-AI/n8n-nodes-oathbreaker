/**
 * Sends real requests to the API. They SPEND CREDIT: a few small answers.
 *
 *   OATHBREAKER_API_KEY="your-api-key" npm run test:live
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HumanMessage, ToolMessage, collect, supply, textOf, weatherTool } from './helpers.mts';

const key = process.env.OATHBREAKER_API_KEY;
const target = {
	key: key ?? '',
	baseUrl: process.env.OATHBREAKER_BASE_URL ?? 'https://oathbreaker.ai/v1',
};
const model = process.env.OATHBREAKER_MODEL ?? 'oathbreaker-glm-5.3-flash';
const skip = key ? false : 'set OATHBREAKER_API_KEY to run the tests that spend credit';
const options = { maxTokens: 2048, reasoningEffort: 'low' };

test('a question gets an answer and token counts', { skip }, async () => {
	const { model: chat } = await supply(target, { model, options });
	const answer = await chat.invoke([
		new HumanMessage('Reply with exactly: Oathbreaker connected.'),
	]);
	assert.match(textOf(answer), /Oathbreaker connected/);
	assert.ok(answer.usage_metadata.input_tokens > 0);
	assert.ok(answer.usage_metadata.output_tokens > 0);
});

test('a streamed answer arrives in pieces', { skip }, async () => {
	const { model: chat } = await supply(target, { model, options });
	const { message, chunks } = await collect(
		await chat.stream([new HumanMessage('Count from one to five, in words.')]),
	);
	assert.ok(textOf(message).length > 0);
	assert.ok(chunks.length > 1);
	assert.ok(message.usage_metadata.output_tokens > 0);
});

test('a tool is called, and its result is used', { skip }, async () => {
	const { model: chat } = await supply(target, { model, options });
	const withTools = chat.bindTools([weatherTool()], { tool_choice: 'required' });
	const question = new HumanMessage('What is the weather in Lisbon? Use the tool.');
	const first = await withTools.invoke([question]);
	assert.equal(first.tool_calls.length > 0, true);
	assert.equal(first.tool_calls[0].name, 'get_weather');

	const results = first.tool_calls.map(
		(call: { id: string }) =>
			new ToolMessage({ content: 'It is 21 degrees and sunny in Lisbon.', tool_call_id: call.id }),
	);
	const second = await chat.bindTools([weatherTool()]).invoke([question, first, ...results]);
	assert.ok(textOf(second).length > 0 || second.tool_calls.length > 0);
});

test('a wrong key fails with the reason the API gives', { skip }, async () => {
	const { model: chat } = await supply({ ...target, key: 'not-a-real-key' }, { model });
	await assert.rejects(
		async () => await chat.invoke([new HumanMessage('Hello')]),
		(error: { httpCode?: string; description?: string }) => {
			assert.equal(error.httpCode, '401');
			assert.match(error.description ?? '', /Code: invalid_api_key/);
			return true;
		},
	);
});
