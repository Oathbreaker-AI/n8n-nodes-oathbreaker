/**
 * Checks the live model list for what the node's Model setting needs.
 *
 * It uses no API key and costs nothing: `npx tsx --test tests/model-list.live.mts`
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LmChatOathbreaker } from '../nodes/LmChatOathbreaker/LmChatOathbreaker.node.ts';

const BASE_URL = process.env.OATHBREAKER_BASE_URL ?? 'https://oathbreaker.ai/v1';

test('the live model list has what the Model setting shows, and the model it starts with', async () => {
	const response = await fetch(`${BASE_URL}/models`);
	assert.equal(response.status, 200);
	const { data } = (await response.json()) as { data: Array<Record<string, unknown>> };
	assert.ok(Array.isArray(data) && data.length > 0);
	for (const model of data) {
		// The list in the node shows the id, with the name beneath it.
		assert.equal(typeof model.id, 'string');
		assert.equal(typeof model.name, 'string');
	}
	const [setting] = new LmChatOathbreaker().description.properties;
	assert.ok(
		data.some((model) => model.id === setting.default),
		`the API no longer lists ${String(setting.default)}`,
	);
});

test('a key that is wrong is refused by the request the credential test makes', async () => {
	const response = await fetch(`${BASE_URL}/models`, {
		headers: { Authorization: 'Bearer not-a-real-key' },
	});
	assert.equal(response.status, 401);
});
