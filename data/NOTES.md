# Notas sobre as fontes (dia 6)

Observações sobre o HTML bruto, conferidas nos arquivos de `raw/`. Servem de entrada para o chunking e a metadata de vigência.

## Arquivos

| Arquivo                  | Conteúdo                             | Artigos               |
| ------------------------ | ------------------------------------ | --------------------- |
| `lc-214-2025.html`       | LC 214/2025 compilada (IBS, CBS, IS) | 1 a 544               |
| `lc-227-2026.html`       | LC 227/2026, que altera a LC 214     | texto original da lei |
| `ctn-lei-5172-1966.html` | CTN compilado                        | 1 a 218               |

## O que a ingestão precisa tratar

1. **Codificação.** Os arquivos estão em windows-1252, não UTF-8. Ler com `new TextDecoder('windows-1252')`, senão os acentos quebram.
2. **Texto antigo e novo no mesmo arquivo.** Na LC 214 compilada, a redação antiga fica riscada (`text-decoration:line-through`, cerca de 1.950 ocorrências; também 35 tags `<strike>`) e a redação nova vem logo depois. Exemplo: o art. 11, § 9º aparece duas vezes. Extrair o texto sem descartar o trecho riscado indexa dispositivo que já não vale.
3. **Marcadores de alteração no texto.** `(Redação dada pela Lei Complementar nº 227, de 2026)`, `(Incluído ...)`, `(Revogado ...)`, `(VETADO)` e `(Promulgação partes vetadas)`. São a fonte natural para a metadata de vigência e de origem da alteração.
4. **Vigência por período.** A LC 214 tem cerca de 40 trechos `(Vigência: ...)`, por exemplo `1º/1/2027 a 31/12/2028`, muitos ligados a tabelas de anexos. Tabelas precisam de tratamento próprio no chunking.
5. **Âncoras para citação.** O HTML tem âncoras por dispositivo, como `art11§9` e `art5-1`. Servem de id estável de chunk e de apoio à citação. Os links de procedência apontam para a lei alteradora, como `Lcp227.htm#art174`.
6. **Script anti-bot.** CTN e LC 214 terminam com um `<script>` do WAF do Planalto (`f5_cspm`). Remover antes de extrair texto.
7. **HTML antigo.** Gerado pelo FrontPage, com `<p>` e `<span>` cheios de estilo inline. A estrutura (artigo, parágrafo, inciso) está no texto (`Art.`, `§`, `I -`), não em tags semânticas.

## Como a ingestão trata isso (`src/ingestion/`)

- **Riscado** (item 2): o texto riscado é separado do texto vigente e não é gravado. Um artigo revogado por inteiro vem todo riscado, com só a nota `(Revogado ...)` fora do risco; ele vira um dispositivo com status `revogado` e sem texto.
- **Marcadores** (item 3): viram `marker`, `status` e `amended_by_norm_id` (quando a lei citada está no corpus).
- **Estrutura** (item 7): a hierarquia vem dos rótulos no início de cada parágrafo. A `key` é montada por ela (`art11§9-III-a`), porque o CTN não tem âncoras (item 5) e a LC 214 só tem âncoras de artigo e de alguns parágrafos.
- **Aspas**: leis alteradoras (LC 227 e os artigos 517 a 543 da LC 214) citam texto de outras leis entre aspas; esse texto é descartado. As aspas da fonte nem sempre fecham, então a sequência dos artigos (n, n-A, n-B, n+1) é a verificação principal.
- **Tabelas**: tudo dentro de `<table>` é ignorado, o que deixa de fora os anexos da LC 214 (item 4) e a tabela de fatores do art. 90 do CTN.
- **Vigência por período** (item 4): `valid_from` e `valid_to` ficam vazios por enquanto.
- **Linhas coladas**: o CTN traz alguns artigos revogados na mesma linha ("Art. 86. (Revogado ...) Art. 87. (Revogado ...)") e faixas ("Arts. 52 a 58"); o parser separa e gera um dispositivo revogado por número.

## Decisão de recorte

- Início: CTN + LC 214/2025, Livro I, Título I (normas gerais do IBS e da CBS). O intervalo exato de artigos é definido no chunking.
- A ingestão grava as três normas inteiras (a `provision.key` e os títulos do parser permitem filtrar depois); LC 214 inteira e LC 227 ficam disponíveis para fases seguintes.
