# Tool selection cases

`cases.json` holds the requests the tool selection eval sends to a model, with
the call it should make first. `npm run eval:tools` lists the tools from the MCP
server, as a client sees them, and scores only the cases marked `done`.

## A case

```json
{
  "id": "t05",
  "prompt": "Qual o texto do art. 173 do CTN?",
  "notes": "Citation with the law. Trap: search_legislation.",
  "status": "done",
  "expected": {
    "tool": "lookup_citation",
    "acceptable": [],
    "args": { "citation": "art. 173" }
  }
}
```

| Field                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`              | The user's message, as a client would send it.                                                                                                                                                                                                                                                                                                                                                                                          |
| `notes`               | What the case tests and the wrong tool nearby.                                                                                                                                                                                                                                                                                                                                                                                          |
| `status`              | `todo` until `expected` is written and checked; `done` cases are scored.                                                                                                                                                                                                                                                                                                                                                                |
| `expected.tool`       | The tool to call first, or `null` when the model should answer or ask without a tool.                                                                                                                                                                                                                                                                                                                                                   |
| `expected.acceptable` | Other tools that are also right as the first call.                                                                                                                                                                                                                                                                                                                                                                                      |
| `expected.args`       | Values the call's arguments must hold. Matching ignores case, accents, punctuation and spaces, and a value only needs to appear inside the argument: `"art. 173"` matches `"Art 173 do CTN"`, and `"21.154.554/0001-13"` matches `"21154554000113"`. Write the whole CNPJ, id or citation: a fragment such as `"154"` also matches other CNPJs. Name only what decides the call (the article, the id, the CNPJ), not the whole wording. |

`expected` is written by hand, from the tool descriptions and the request alone,
never from a model's output. `src/mcp/tool-eval.spec.ts` checks that tool names exist,
that the arguments are ones the tool takes and that a `done` case has `expected`.

## Scores

- **Right tool**: the first call is `tool` or one in `acceptable`; for `null`, no call at all.
- **Right arguments**: of the cases that expect a tool, the share whose first call carries every value in `args`.
- **No tool when none is needed**: of the `null` cases, the share with no call.
- **Extra calls**: calls after the first in the same step, or any call in a `null` case.

Only the model's first step is scored and no tool runs, so a case costs one
model call and needs no data. Runs vary; compare more than one run per model.
