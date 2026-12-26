# Changelog

## 0.1.1 (2026-12-26)

- The error for a message with an image, audio or a file says that this node sends text only. It used to say the models read text only; most of them read images when you call the API directly.

## 0.1.0 (2026-12-03)

First release.

- **Oathbreaker Chat Model**, a chat model for n8n's AI Agent and the other AI nodes, with the models loaded from the Oathbreaker AI API.
- **Oathbreaker API** credential, tested against the API's model list when it is saved.
- Tool calling and streaming. A streamed tool call is passed on once it has arrived whole.
- An answer cut off in the middle of a tool call stops the workflow with an error, and the tool is not run.
- An error's description carries the API's own message, error code and request ID.
- A failed request is sent once, and a request may take up to 650 seconds.
- Stop sequences are applied to the answer after it arrives, because the API has none.
