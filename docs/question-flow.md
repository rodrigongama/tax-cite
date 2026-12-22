# How a question becomes an answer

This walks through every step of `AnswerService.answer` (`src/answer/answer.service.ts`), with real data at each step. The main example is eval question q110; other questions show the branches. The ids are from the earlier 118-question set (version 4 of `questions.json`, since replaced by version 5), and the runs used the 6,000-character expansion limit. For where the data comes from and how it is stored, see [architecture.md](architecture.md) and [tables.md](tables.md).

| Step                                           | Code                                                     | Main example (q110)                            |
| ---------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------- |
| 1. Citation regex and lookup by key            | `citations.ts`, `citation-lookup.ts`                     | "art. 148 da LC 227" → found, put first        |
| 2. Embedding, semantic search (top 40), rerank | `search-methods.ts`, `reranker.ts`, `hybrid-search.ts`   | art. 149 paragraphs found; reranker keeps them |
| 3. Merge (top 10)                              | `mergeCited`                                             | art. 148 first, then the reranked chunks       |
| 4. Rules before the model                      | `beforeModel`                                            | no rule fires                                  |
| 5. Expansion to up to 6 articles               | `article-expansion.ts`                                   | 5 chunks → 2 whole articles                    |
| 6. Prompt with sources S1…S6, LLM, Zod         | `answer-prompt.ts`, `answer-schema.ts`, `llm-gateway.ts` | DeepSeek answers from S2                       |
| 7. Rules after the model                       | `checkModelAnswer`                                       | S2 is a real source: kept                      |
| 8. Answer                                      | `AnswerResult`                                           | answered, citing LC 227/2026, art. 149         |

**Where the examples come from.** Steps 1, 4 and 5 and the prompt in step 6 were rerun with the project's own functions on the real corpus (PGlite, no embeddings needed). Steps 2 and 3 come from `logs/retrieval-eval-2026-12-20T00-15-57-223Z.json`, which keeps the top 5 of each method; steps 6 to 8 come from `logs/answer-eval-deepseek-v4-flash-article-2026-12-20T00-24-08-796Z.json`. The logs do not keep the full top 10 or the exact prompt, so step 5 here starts from the top 5 that the log shows.

## 1. Citation regex and lookup by key

`extractCitations` reads citations with regular expressions: "art. 148 da LC 227", "art. 11, § 9º", "parágrafo único", "inciso III", lettered articles ("art. 155-A") and law aliases (CTN, Código Tributário Nacional, Lei 5.172; LC or Lei Complementar 214 and 227). It costs nothing and is deterministic. `resolveCitations` then fetches the cited provision by `norm.short_name` + `provision.key`, not by similarity, and gives each citation a status.

q110: _"O art. 148 da LC 227 define a incidência do ITCMD. O que é imune a esse imposto?"_

```json
{
  "raw": "art. 148",
  "norm": "LC 227/2026",
  "key": "art148",
  "status": "found",
  "resolvedBy": "question"
}
```

The cited chunk comes back marked `cited: true`: the whole art. 148 (one chunk, 1,104 characters, `wholeArticle: true`).

The other statuses, from the negative eval questions:

| Question                              | Status                                                                | What happens next                                         |
| ------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------- |
| n14 "O que diz o art. 173?"           | `ambiguous`, candidates CTN, LC 214/2025, LC 227/2026                 | step 4 asks which law                                     |
| n12 "O que diz o art. 217 da LC 214?" | `revogado`, marker "(Revogado pela Lei Complementar nº 227, de 2026)" | becomes a status source in step 6                         |
| n09 "O que diz o art. 999 do CTN?"    | `not_found`                                                           | a note in the prompt: "não existe nos textos disponíveis" |

An article cited without its law is not ambiguous if only one law has it, or if the question's meaning points to one (`resolvedBy: similarity`, using the question's embedding).

## 2. Embedding, semantic search (top 40) and rerank

The question is embedded once by `baai/bge-m3` (1024 numbers, through OpenRouter). With that vector, two lookups run in parallel: semantic search (cosine distance on the HNSW index, top 40) and the citation lookup of step 1. Then the 40 semantic candidates go to `cohere/rerank-5-fast`, a cross-encoder that reads the question and each chunk together and reorders them. 40 is the rerank pool (`DEFAULT_RERANK_CANDIDATES`): semantic search fetches exactly what the reranker reads. Keyword search (Postgres full-text search on `chunk.tsv`) does not run: it scored far below semantic search, and the README's "Design decisions" records why.

The eval below ran before that change, with semantic search fetching 50 and the reranker reading the first 40, so the reranked list is the same. In `npm run search -- "imunidade do ITCMD" --method semantic --k 50`, the cited art. 148 comes 41st: just outside the pool, which is why the lookup by key matters.

q110, top 5 of each list in the retrieval eval:

| Rank | Semantic search alone            | After rerank (with the cited article first) |
| ---- | -------------------------------- | ------------------------------------------- |
| 1    | LC 227/2026, art. 149, § 1º, III | LC 227/2026, art. 148 (cited)               |
| 2    | LC 227/2026, art. 149            | LC 227/2026, art. 149, § 1º, III            |
| 3    | LC 227/2026, art. 149, I, a      | LC 227/2026, art. 149, § 1º, II             |
| 4    | LC 227/2026, art. 149, § 1º, II  | LC 227/2026, art. 149, § 1º, I              |
| 5    | LC 227/2026, art. 149, I, f      | LC 227/2026, art. 149, § 1º, IV             |

Semantic search finds the answer (art. 149, immunities) but not the article the question cites (art. 148): the eval needs both, so semantic search alone misses it within the top 10. The lookup by key adds it in first place.

A chunk of art. 149 as stored: its header, the caput and the paragraph above it, then its own text:

```text
LC 227/2026 | LIVRO II - DO IMPOSTO SOBRE A TRANSMISSÃO CAUSA MORTIS E DOAÇÃO DE QUAISQUER BENS OU DIREITOS (ITCMD) | TÍTULO I - DISPOSIÇÕES GERAIS | CAPÍTULO III - DA IMUNIDADE E DA NÃO INCIDÊNCIA
Art. 149. É imune ao ITCMD:
§ 1º O gozo das imunidades de que trata este artigo aplica-se:
III - exclusivamente às pessoas jurídicas sem fins lucrativos que atendam, de forma cumulativa, aos requisitos previstos no art. 14 da Lei nº 5.172, de 25 de outubro de 1966, nas hipóteses previstas nas alíneas “d”, “e” e “f” do inciso I e na alínea “b” do inciso III do caput deste artigo;
```

Latency in the retrieval eval (median / p95 per question): embedding 572 / 1,567 ms, the lookups (then including keyword search) 57 / 81 ms, rerank 710 / 814 ms, total 1,340 / 2,406 ms.

## 3. Merge (top 10)

`mergeCited` puts the chunks of cited provisions first, then the reranked chunks, without repeats, and cuts the list. With article context (the default) it keeps 10, because step 5 groups them into fewer articles; with chunk context it keeps 6. The "after rerank" column above is already this merged list: art. 148 first because the question cites it.

If the reranker fails (timeout, 5xx after retries), the list falls back to cited + semantic order (`routed`), so a reranker outage degrades the ranking instead of breaking answers.

## 4. Rules before the model

`beforeModel` decides some cases without calling the LLM:

- An ambiguous citation gets a clarifying question. n14, real answer: _"O art. 173 existe em mais de uma lei (CTN, LC 214/2025, LC 227/2026). De qual delas você está falando?"_ Status `clarify`, no model call, cost zero, 1.2 s (all of it retrieval).
- No chunks at all: a cited provision that is revoked or vetoed is reported with the source's note; otherwise the question is refused (`citation_not_found` or `no_sources`).

q110 has a found citation and chunks, so no rule fires.

In practice the "no chunks" branch only fires on an empty index: semantic search always returns its top 40. So n09 (art. 999 does not exist) and n12 (art. 217 revoked) go on to the model, with the note or the status source of step 6, and the model refuses or reports.

## 5. Expansion to up to 6 articles

`expandToArticles` turns the chunks into the articles they came from ("small to big": search small, read big). Chunks of the same article become one source at the rank of the best one. An article of up to 10,000 characters goes whole (all but LC 227 art. 113); a longer one goes as its caput plus the paragraphs and items the chunks came from, with `[…]` where text was left out.

q110, the 5 merged chunks above:

| In (chunks)                                  | Characters | Out (articles)                   | Characters |
| -------------------------------------------- | ---------- | -------------------------------- | ---------- |
| LC 227/2026, art. 148 (whole article, cited) | 1,104      | S1: LC 227/2026, art. 148, whole | 1,104      |
| LC 227/2026, art. 149, § 1º, III             | 579        | S2: LC 227/2026, art. 149, whole | 3,548      |
| LC 227/2026, art. 149, § 1º, II              | 513        |                                  |            |
| LC 227/2026, art. 149, § 1º, I               | 474        |                                  |            |
| LC 227/2026, art. 149, § 1º, IV              | 626        |                                  |            |

Four pieces of art. 149 become one source with the whole list of immunities. With chunk context, the model got only those pieces and refused: _"As fontes não apresentam a lista completa das hipóteses de imunidade do ITCMD previstas no art. 149 da LC 227/2026, pois trazem apenas trechos do §1º e um caso específico."_ With article context it answered. The real run started from 10 chunks, so it may have had more sources after S2.

A long article goes in part. With the limit at 6,000 characters, LC 214/2025, art. 26 (8,649) for q18 became the caput, § 1º and § 10, with `[…]` between them; the model refused because inciso IV, which held the answer, was left out. The limit is now 10,000, so only LC 227/2026, art. 113 (13,242) still goes in part.

## 6. Prompt with sources S1…S6, LLM and Zod

`buildAnswerPrompt` numbers the sources and states the rules. Sources first come from revoked or vetoed cited provisions (`statusSources`), then the articles. The prompt for q110 as the project builds it from the two articles above:

```text
Você é um assistente de direito tributário brasileiro. Responda à pergunta usando apenas as fontes abaixo, que são trechos da legislação em vigor (CTN, LC 214/2025 e LC 227/2026).

Regras:
1. Use somente o que está escrito nas fontes. Não use conhecimento próprio sobre a lei: a legislação mudou recentemente e as fontes são a redação atual.
2. Cite cada afirmação com o id da fonte entre colchetes, por exemplo [S1]. Liste em "sources" os ids que você usou.
3. Se as fontes não responderem à pergunta, ou responderem só em parte do que é essencial, use status "refused" e diga o que falta. Não complete com suposições.
4. Se uma fonte disser que o dispositivo está revogado ou vetado, isso é a resposta: use status "answered", diga que foi revogado (ou vetado) e cite a fonte e a norma que revogou, quando houver.
5. Se a pergunta depender de fatos do caso que não foram informados, responda o que a lei diz e diga quais fatos mudam a conclusão.
6. Responda em português, de forma direta, em até dois parágrafos curtos.

Fontes:
[S1] LC 227/2026, art. 148
LC 227/2026 | LIVRO II - DO IMPOSTO SOBRE A TRANSMISSÃO CAUSA MORTIS E DOAÇÃO DE QUAISQUER BENS OU DIREITOS (ITCMD) | TÍTULO I - DISPOSIÇÕES GERAIS | CAPÍTULO II - DO FATO GERADOR
Art. 148. O ITCMD incide sobre a transmissão de quaisquer bens ou direitos para os quais se possa atribuir valor econômico, havidos por:
I - sucessão causa mortis; ou
II - doação.
§ 1º O imposto incide nas transmissões causa mortis e doações decorrentes de contratos no exterior com características similares às do trust, bem como aos contratos de fidúcia no País que vierem a ser instituídos com características similares às do trust, salvo se o domicílio do adquirente for no exterior, conforme definido nesta Lei Complementar.
§ 2º Ocorrem tantos fatos geradores distintos quantos sejam os sucessores ou donatários, em relação a cada ente federativo competente para exigir o ITCMD, ainda que os bens ou direitos sejam indivisíveis, respeitada a fração ideal de cada adquirente.
§ 3º A ocorrência do fato gerador na transmissão causa mortis independe da instauração de inventário ou arrolamento, judicial ou extrajudicial.

[S2] LC 227/2026, art. 149
LC 227/2026 | LIVRO II - DO IMPOSTO SOBRE A TRANSMISSÃO CAUSA MORTIS E DOAÇÃO DE QUAISQUER BENS OU DIREITOS (ITCMD) | TÍTULO I - DISPOSIÇÕES GERAIS | CAPÍTULO III - DA IMUNIDADE E DA NÃO INCIDÊNCIA
Art. 149. É imune ao ITCMD:
I - a transmissão causa mortis ou por doação em que figure como sucessor ou donatário:
a) a União, os Estados, o Distrito Federal e os Municípios;
b) as autarquias, as fundações instituídas e mantidas pelo poder público e a empresa pública prestadora de serviço postal;
[… rest of art. 149, 3,548 characters in all, elided in this doc]

Pergunta: O art. 148 da LC 227 define a incidência do ITCMD. O que é imune a esse imposto?
```

For n12, the revoked article becomes source S1, with a negative `chunkId` so the code can tell it apart from a real chunk:

```text
[S1] LC 214/2025, art. 217
Situação: revogado, sem redação em vigor. Nota da fonte: (Revogado pela Lei Complementar nº 227, de 2026)
```

For n09, the prompt gets a note under the rules: _"CTN, art. 999: não existe nos textos disponíveis. Não invente o conteúdo."_

The prompt goes to the model in `ANSWER_MODEL` (default `deepseek-v4-flash`) through `LlmGateway.generateStructured`, which asks for JSON matching `modelAnswerSchema` (Zod) and retries up to 3 times if the output does not match:

```ts
z.object({
  status: z.enum(['answered', 'refused']),
  answer: z.string(), // Portuguese, citing [S1], [S2] inline
  sources: z.array(z.string()), // e.g. ["S1", "S3"]
  provisions: z.array(z.string()), // e.g. ["LC 227/2026, art. 149, I, b"]
  refusalReason: z.string().nullable(),
});
```

q110, real usage: 1,949 input tokens, 926 output tokens, 4.4 s, US$ 0.00026. Only public legislation goes to the provider.

## 7. Rules after the model

`checkModelAnswer` does not trust the model's ids:

- Ids are collected from `sources` and from `[S#]` in the text. Ids that do not exist are dropped and reported in `invalidSourceIds`. In the 133 cases of the last eval, there were none.
- Declared provisions are read with the citation regex and kept only if they belong to an article among the sources used; the rest go to `invalidProvisions`. Sources are whole articles, so `[S2]` alone does not say which item the answer used: the declared provision does, and the answer eval compares it with the key (exact, only the article, another part of the article).
- An answer left with no valid source becomes a refusal (`answer_without_valid_source`).
- A refusal stays a refusal, unless it cites a status source: saying a provision is revoked is an answer, even if the model labelled it "refused".

Real cases:

| Question | Model said                               | After the check                                                                                                                                     |
| -------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| q110     | answered, citing [S2]                    | S2 exists (LC 227/2026, art. 149): answered                                                                                                         |
| n12      | answered, citing [S1], the status source | answered: "O art. 217 da LC 214/2025 foi revogado e não possui redação em vigor. A revogação foi feita pela Lei Complementar nº 227, de 2026 [S1]." |
| n09      | refused                                  | refused: the article does not exist in the corpus                                                                                                   |
| q24      | refused                                  | refused, but wrongly: the answer (LC 227/2026, art. 67, impugnação) was never retrieved, a retrieval failure                                        |

## 8. Answer

`AnswerResult` for q110, trimmed:

```json
{
  "status": "answered",
  "text": "De acordo com o art. 149 da LC 227/2026, são imunes ao ITCMD: (1) transmissões causa mortis ou doações em que o sucessor ou donatário seja a União, Estados, DF, Municípios, autarquias, [...] [S2]. O gozo dessas imunidades está condicionado ao cumprimento de requisitos específicos [...] [S2].",
  "sources": [
    {
      "id": "S2",
      "citation": "LC 227/2026, art. 149",
      "norm": "LC 227/2026",
      "provisionKey": "art149",
      "cited": false,
      "wholeArticle": true,
      "content": "LC 227/2026 | LIVRO II ... Art. 149. É imune ao ITCMD: ..."
    }
  ],
  "citations": [
    {
      "raw": "art. 148",
      "norm": "LC 227/2026",
      "key": "art148",
      "status": "found"
    }
  ],
  "model": "deepseek-v4-flash",
  "usage": {
    "retrievalMs": 1288,
    "modelMs": 4406,
    "cost": 0.00026058,
    "inputTokens": 1949,
    "outputTokens": 926
  }
}
```

`POST /answer` and `npm run answer` add a review note to every answer: _"Resposta preliminar gerada a partir da legislação; revise antes de usar em um parecer."_ The status is one of `answered`, `refused` or `clarify`; the sources carry the text the model read, so a reviewer, or the faithfulness eval, can check every sentence against it.
