# AgentX: local RAG assistant

A chat assistant that answers questions from your own files. The model runs on your
computer with [Ollama](https://ollama.com), so no document and no question is sent to
a cloud API. The interface is in Arabic (right to left). You can ask in Arabic or
English; it answers in Arabic unless you ask for another language.

![AgentX answering a question from a document](media/chat.png)

## What it does

- Reads PDF, Word, Excel, CSV and text files from `DataBase/`.
- Routes every message first: a small LLM call picks one of four paths, so small talk
  never searches the documents and a file list never needs the model.
- Streams the answer word by word. The API response also lists the files it used.
- Remembers the last file per conversation, so "what about its columns?" works.
- Keeps chat history in the browser.

## How it works

```mermaid
flowchart LR
  A[Message] --> B{Router<br/>LLM, JSON output}
  B -->|general_chat| E[Model]
  B -->|file_list| C[List of files]
  B -->|file_summary| D[Columns, rows, sample]
  B -->|database_question| F[Keyword search<br/>top 8 chunks]
  F --> E
  C --> G[Streamed answer]
  D --> G
  E --> G
```

| Step | Detail |
|---|---|
| Chunking | 1,400 characters with a 250 character overlap |
| Search | keyword scoring on normalised Arabic and English text |
| Model | any Ollama chat model, `qwen3.5:4b` by default |
| Transport | server-sent events from an Express server |

## Run it

You need Node.js 20.12 or newer and Ollama.

```bash
git clone https://github.com/SherifShawky01/agentx-local-rag.git
cd agentx-local-rag
npm install
ollama pull qwen3.5:4b
npm start                    # http://localhost:3000
```

Two small sample files are included, so you can try "How many days of annual leave do
we have?" right away. Put your own files in `DataBase/` and restart. Git ignores
everything in that folder except the samples.

Settings are optional: copy [.env.example](.env.example) to `.env` to change the port,
the Ollama address or the models.

## Tests

```bash
npm test
```

Five tests start the real server against a fake Ollama and check loading, retrieval,
routing, file memory, and that documents and server code cannot be downloaded.

## Layout

| Path | Contents |
|---|---|
| `server.js` | file loaders, router, search, streaming |
| `public/` | the chat page |
| `DataBase/` | your documents |
| `test/` | tests |

## Limits

- Search is by keyword, not by embeddings: ask in the document's language, because an
  Arabic question does not match an English file.
- A very small model can pick the wrong path and answer from its own knowledge. A 3B
  model did this in testing, so check important answers against the file.
- There is no OCR or vision: scanned PDFs give no text, and images are only listed.
  PDFs and images attached in the chat are ignored; text, CSV and Excel files work.
- The server listens on this computer only and has no login.
