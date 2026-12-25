# Connecting to TaxCite

TaxCite offers its tools over the Model Context Protocol. Any MCP client can use them: an assistant such as Claude, an agent framework, or your own code. This page assumes the API runs at `$TAXCITE_API` (for example `https://api.example.com`); the MCP endpoint is `$TAXCITE_API/mcp`.

## Without a key

Legislation, answers and public contracts (PNCP) are open, within a per-IP rate limit. Point the client at the endpoint with no credentials.

Claude Code:

```bash
claude mcp add --transport http taxcite "$TAXCITE_API/mcp"
```

Claude Desktop and claude.ai: Settings → Connectors → Add custom connector, with the URL `$TAXCITE_API/mcp`.

## With a key

A key is issued per client, with the scopes it may use, by whoever runs TaxCite (`npm run keys -- create`). It is shown once. Send it as a bearer token:

```bash
claude mcp add --transport http taxcite "$TAXCITE_API/mcp" \
  --header "Authorization: Bearer taxcite_..."
```

| Scope              | Tools                                                                           |
| ------------------ | ------------------------------------------------------------------------------- |
| `legislation:read` | `search_legislation`, `lookup_citation`, `lookup_cnpj`                          |
| `answer`           | `answer_tax_question`                                                           |
| `extract`          | `extract_contract`, `read_nfse`, `start_contract_review`, `get_contract_review` |
| `documents:upload` | uploading your own documents (`/documents`)                                     |

The client lists only the tools the key allows. A key that is wrong, expired or revoked gets 401.

## Your own documents

Uploading needs a key with `documents:upload`, issued with the consent of someone who can give it for the client: the document's text goes to the model provider, on endpoints that neither keep nor train on the data. An NFS-e is read without a model and goes to no provider.

```bash
curl -X POST "$TAXCITE_API/documents?filename=contrato.pdf" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/pdf" \
  --data-binary @contrato.pdf
# {"id":"24807bc0-...","kind":"contract","filename":"contrato.pdf","size":1865420,"deleteAfter":null,...}
```

Send a contract as `application/pdf` and an NFS-e of the national standard as `application/xml`, up to 20 MB. Then ask the assistant to read it by its id ("extract the contract 24807bc0-..."), which calls `extract_contract` or `read_nfse`.

By default the document is deleted as soon as a tool has read it. To keep it for later calls, add `&retentionDays=7` (1 to 30) to the upload. `GET /documents` lists the key's documents and `DELETE /documents/<id>` deletes one. Revoking the key deletes all of them.

## Contract reviews

A review reads a contract, answers each of its tax points from the law, and waits for a person to approve, correct or discard each answer before it writes the report. An assistant can start and read one (`start_contract_review`, `get_contract_review`, or the `review_contract` prompt); only a person decides, over HTTP or on the review screen of the web UI.

```bash
curl -X POST "$TAXCITE_API/reviews" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" -d '{"documentId":"24807bc0-..."}'
# {"id":"6a81424b-...","stage":"reading",...}
curl "$TAXCITE_API/reviews/6a81424b-..." -H "Authorization: Bearer $KEY"
# stage: reading -> planning -> answering -> awaiting_review, with the draft's points
curl -X POST "$TAXCITE_API/reviews/6a81424b-.../decision" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"reviewer":"Ana Souza","decisions":[{"pointId":"invoice","decision":"approve"},{"pointId":"withholding-iss","decision":"discard"}]}'
curl "$TAXCITE_API/reviews/6a81424b-.../report.md" -H "Authorization: Bearer $KEY"
```

A decision lists every point of the draft: `approve`, `discard`, or `edit` with the corrected `text`, and an optional `note`. A public contract can be reviewed without a key, with `{"pncpId":"..."}`. A draft not decided in 14 days expires.

## From code

Any MCP SDK works. With the TypeScript SDK:

```ts
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';

const client = new Client({ name: 'my-app', version: '1.0.0' });
await client.connect(
  new StreamableHTTPClientTransport(new URL(`${process.env.TAXCITE_API}/mcp`), {
    requestInit: {
      headers: { authorization: `Bearer ${process.env.TAXCITE_KEY}` },
    },
  }),
);
const { tools } = await client.listTools();
const result = await client.callTool({
  name: 'lookup_citation',
  arguments: { citation: 'art. 173 do CTN' },
});
await client.close();
```

A tool that cannot do what was asked returns `isError: true` with a message that says what to do next (for example, to search by topic when the text holds no citation). Hand it back to the model as the tool's result.

## On your own machine (stdio)

With the repository set up (database loaded, see the README), the server can also run over stdio, started by the client. It serves the scopes of a caller without a key; your own documents go through the HTTP endpoint.

```bash
npm run build
```

Claude Code:

```bash
claude mcp add taxcite -- node --env-file=/path/to/tax-cite/.env /path/to/tax-cite/dist/mcp-stdio.js
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "taxcite": {
      "command": "node",
      "args": [
        "--env-file=/path/to/tax-cite/.env",
        "/path/to/tax-cite/dist/mcp-stdio.js"
      ]
    }
  }
}
```

## What to expect

- Answers cite the provision behind each claim and refuse when the law in TaxCite does not cover the question (CTN, LC 214/2025 and LC 227/2026, text in force). State and municipal law and case law are not in it.
- Every result is a draft for a person to review, not legal advice.
- Contract extraction takes about 20 to 45 seconds; set the client's tool timeout above that.
