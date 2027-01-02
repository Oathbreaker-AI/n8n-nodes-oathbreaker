# n8n-nodes-oathbreaker

An [n8n](https://n8n.io) community node that brings the models of [Oathbreaker AI](https://oathbreaker.ai) to n8n's AI nodes. Oathbreaker is a prepaid model API that serves abliterated GLM, DeepSeek and Kimi models, with streaming, tool calling and reasoning.

The package adds one node, **Oathbreaker Chat Model**. Connect it to the Chat Model input of an AI Agent, a Basic LLM Chain or any other node that takes a chat model.

[Installation](#installation) ·
[Credentials](#credentials) ·
[The node](#the-node) ·
[Usage](#usage) ·
[Compared with the OpenAI Chat Model node](#compared-with-the-openai-chat-model-node) ·
[Compatibility](#compatibility) ·
[Development](#development)

## Installation

In n8n, open **Settings > Community Nodes**, choose **Install** and enter `n8n-nodes-oathbreaker`. The [n8n guide to community nodes](https://docs.n8n.io/integrations/community-nodes/installation/) covers the other ways to install one.

## Credentials

[Create an account](https://oathbreaker.ai/sign-up), add prepaid credit and create a key in your [dashboard](https://oathbreaker.ai/dashboard). In n8n, create an **Oathbreaker API** credential and paste the key. Leave the base URL as it is.

When you save the credential, n8n checks the key by asking the API for its model list. That request costs nothing.

Every request the node sends is billed per token at the rates on the [pricing page](https://oathbreaker.ai/pricing).

## The node

| Setting | What it does |
|---|---|
| Model | The model that answers. The list is loaded from the API, so a model added later shows up without an update of this package |
| Maximum Number of Tokens | The most the model may write in one answer, reasoning included. Without it the API allows 8,192. A value above what the model can write is lowered to that |
| Reasoning Effort | Low, High or Max. Every model reasons before it answers; this sets how much. More effort can take longer and use more output tokens |
| Sampling Temperature | 0 to 2 |
| Top P | 0 to 1 |

The last four are under **Options**. An option you do not add is not sent, and the API then uses its own default.

## Usage

**Tools.** Tools connected to the AI Agent are offered to the model as function tools. The API returns tool calls and n8n runs them. A streamed tool call is passed on once it has arrived whole.

**An answer cut off in the middle of a tool call** stops the workflow with an error that says so, and the tool is not run. This happens when the model reaches its token limit while it writes the call: raise Maximum Number of Tokens, or lower Reasoning Effort, because reasoning counts towards the same limit.

**Streaming** works where n8n streams: behind a Chat Trigger or a Webhook that is set to respond by streaming, the answer arrives piece by piece.

**Errors.** The description of an error is the API's own message, followed by its error code and request ID. A workflow that streams its answer passes that description on to whoever asked. The [API reference](https://oathbreaker.ai/docs#errors) explains the errors. Give the request ID to Oathbreaker support when you ask about a request.

**A failed request is sent once.** The node does not repeat it by itself. Before you run a step again after a timeout, [check your usage](https://oathbreaker.ai/dashboard): a timeout does not show that nothing was charged.

**Long answers.** The node waits up to 650 seconds for an answer, the value the API reference uses in its own examples. n8n's usual limit for a request is 300 seconds.

**Stop sequences.** The API has none. When another node passes stop sequences, this node cuts the answer at the first one after it arrives. The model still writes its whole answer, and the account pays for all of it.

**Text only.** This node sends and receives text. Images and files are not sent to the API. Every model except `oathbreaker-glm-5.3` reads images when you call the API directly.

**Reasoning** is kept out of the answer. n8n's AI Agent rebuilds the conversation after each tool run without the model's reasoning, so the follow-up request goes out without it. The API accepts the request either way.

**Token counts.** n8n shows the counts the API reports. In a streamed run it shows its own estimate instead.

## Compared with the OpenAI Chat Model node

n8n's own OpenAI Chat Model node reaches Oathbreaker too, once the Base URL of its credential is set to `https://oathbreaker.ai/v1`. With n8n 2.49.9 the two differed like this:

| | OpenAI Chat Model node pointed at Oathbreaker | Oathbreaker Chat Model node |
|---|---|---|
| Setting up | An OpenAI credential with its Base URL changed | An Oathbreaker credential: paste the key |
| Endpoint | The Responses API, unless **Use Responses API** is turned off | Chat Completions |
| An AI Agent uses a tool | Works with the Responses API. With **Use Responses API** turned off, the tool runs and the next request is refused: n8n sends the model's tool call with an empty list where the API wants text | Works |
| The API answers with a server error | The request is sent three times | The request is sent once |
| What an error shows | The API's message | The API's message, error code and request ID |

## Compatibility

Tested with n8n 2.46.5 and 2.49.9, self-hosted. n8n's guidance for nodes of this kind is n8n 2.46.1 or later.

In those tests the node ran with the AI Agent (with and without tools, streamed and not), the Basic LLM Chain, the Information Extractor and the Text Classifier.

The node is built on [`@n8n/ai-node-sdk`](https://www.npmjs.com/package/@n8n/ai-node-sdk), which n8n labels a preview that may change without notice. If an n8n update breaks the node, please [open an issue](https://github.com/Oathbreaker-AI/n8n-nodes-oathbreaker/issues).

The package has no dependencies of its own.

## Not offered

- **Embeddings.** Oathbreaker serves chat models only. For a vector store, take the embedding model from another provider.
- **Images, audio and files.**
- **Hosted tools** such as web search. Connect an n8n tool node instead.

## Development

```sh
npm install
npm run lint
npm run build
npm test
```

The tests run the node the way the AI Agent runs it, against a local stand-in for the API (`tests/mock-api.mts`) that refuses what the API reference says the API refuses. They never leave your computer, and they say nothing about model quality or speed.

```sh
npx tsx --test tests/model-list.live.mts
OATHBREAKER_API_KEY="your-api-key" npm run test:live
```

The first command checks the live model list for what the node's Model setting needs; it uses no key and costs nothing. The second sends real requests and **spends credit**.

### Releasing

n8n asks for community nodes to be published from GitHub Actions with an npm provenance statement. Publishing a GitHub release whose tag is the version in `package.json`, such as `v0.1.0`, runs `.github/workflows/publish.yml`, which tests, lints, builds and publishes. The file explains the one-time setup on npmjs.com.

## Resources

- [Oathbreaker API reference](https://oathbreaker.ai/docs)
- [Models and prices](https://oathbreaker.ai/pricing)
- [Uncensored LLM API](https://oathbreaker.ai/uncensored-llm-api): every model, and what whole jobs cost
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)

## Version history

See [CHANGELOG.md](CHANGELOG.md).

## License

MIT. Oathbreaker AI is operated by Formacha LLC. Oathbreaker operates the API and billing, not the development of the underlying models.
