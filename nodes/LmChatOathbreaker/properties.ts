import type { INodeProperties } from 'n8n-workflow';

export const properties: INodeProperties[] = [
	{
		displayName: 'Model',
		name: 'model',
		type: 'options',
		description:
			'The model that writes the answer. <a href="https://oathbreaker.ai/pricing">See what each one costs</a>.',
		typeOptions: {
			loadOptions: {
				routing: {
					request: {
						method: 'GET',
						url: '/models',
					},
					output: {
						postReceive: [
							{
								type: 'rootProperty',
								properties: {
									property: 'data',
								},
							},
							{
								type: 'setKeyValue',
								properties: {
									name: '={{$responseItem.id}}',
									value: '={{$responseItem.id}}',
									description: '={{$responseItem.name}}',
								},
							},
						],
					},
				},
			},
		},
		default: 'oathbreaker-glm-5.3',
	},
	{
		displayName: 'Options',
		name: 'options',
		placeholder: 'Add Option',
		description: 'Additional options to add',
		type: 'collection',
		default: {},
		options: [
			{
				displayName: 'Maximum Number of Tokens',
				name: 'maxTokens',
				default: 8192,
				typeOptions: { minValue: 1 },
				description:
					'The most tokens the model may write in one answer. Its reasoning counts towards this. Without this option the API allows 8,192, and a value above what a model can write is lowered to what it can.',
				type: 'number',
			},
			{
				displayName: 'Reasoning Effort',
				name: 'reasoningEffort',
				default: 'low',
				description:
					'How much the model thinks before it answers. More effort can take longer and use more output tokens. Without this option each model uses its own default.',
				type: 'options',
				options: [
					{
						name: 'Low',
						value: 'low',
					},
					{
						name: 'High',
						value: 'high',
					},
					{
						name: 'Max',
						value: 'max',
					},
				],
			},
			{
				displayName: 'Sampling Temperature',
				name: 'temperature',
				default: 0.7,
				typeOptions: { maxValue: 2, minValue: 0, numberPrecision: 2 },
				description:
					'Controls randomness. A lower value makes the answer more predictable, a higher one more varied.',
				type: 'number',
			},
			{
				displayName: 'Top P',
				name: 'topP',
				default: 1,
				typeOptions: { maxValue: 1, minValue: 0, numberPrecision: 2 },
				description:
					'Limits the model to the most likely words whose chances add up to this share. Change this or the temperature, not both.',
				type: 'number',
			},
		],
	},
];
