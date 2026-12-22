# Contract corpus

Thirty public service contracts, the documents the contract extractor reads and its answer key (`evals/extraction/contracts.json`) is written from. They are published on [PNCP](https://pncp.gov.br) (Portal Nacional de Contratações Públicas), where every public body must publish its contracts under Lei 14.133/2021. Being public, they can be sent to external LLM providers; real client contracts never go in this folder.

- `sources.json`: for each contract, its PNCP control number and page, the URL of the PDF, the public body, the supplier, the download date and the SHA-256.
- `raw/`: the PDFs, not committed (about 65 MB). `npm run contracts -- fetch` downloads them from PNCP and checks each SHA-256; it fails if PNCP now serves a different file.

## How they were chosen

`npm run contracts -- discover` listed the contracts published on PNCP on six days between 2026-11-04 and 2026-12-09 (two pages of 500 per day) and kept the first contracts (not amendments) for services, with a company, of R$ 20,000 or more, that have a PDF: 499 candidates. The 30 were picked by hand for a mix, not at random:

- **Who contracts:** 16 state, 8 municipal and 6 federal bodies, from 16 states.
- **The service:** engineering and maintenance, cleaning, security, drivers and receptionists (labour supplied on site), software support and licences, laboratory tests and veterinary care, consulting, events and shows, advertising and official publications, transport, waste management, catering.
- **The PDF:** 23 with a text layer, 6 scanned (OCR needed) and one (c23) whose text layer is a bad OCR of the scan.
- **Tax content:** of the 24 PDFs with a text layer, 20 mention withholding (retenção) and all mention taxes, often only by reference to the law; the scanned ones were not searched. Contracts without tax clauses make `null` and empty lists part of the answer key.
- **Traps:** vehicle rental without a driver (c21) and machine hours (c18), which may be leases rather than services; software licences (c09); pay TV (c22), a telecom service; postal services (c25); graphic material supplied under a service contract (c12); a supplier that is an association (c05); a contract that names the tax reform (c14).

Variety in the documents matters more than their number: two contracts from the same body usually share a template, so no body has more than two.

| Id  | Public body                                                       | UF  | Sphere    | Pages | PDF     | Subject on PNCP                                              |
| --- | ----------------------------------------------------------------- | --- | --------- | ----- | ------- | ------------------------------------------------------------ |
| c01 | Tribunal de Justiça do Estado de Minas Gerais                     | MG  | state     | 29    | text    | Engineering consulting: façades and glass roof               |
| c02 | Secretaria de Estado da Saúde                                     | ES  | state     | 43    | text    | Corrective and preventive maintenance at a hospital          |
| c03 | Secretaria de Esportes                                            | PE  | state     | 21    | text    | Drivers with dedicated labour (price registration)           |
| c04 | Fundação de Cultura de Mato Grosso do Sul                         | MS  | state     | 15    | text    | Show by a music duo                                          |
| c05 | Conselho Nacional de Justiça                                      | DF  | federal   | 17    | text    | Recyclable waste management, by a waste pickers' association |
| c06 | Instituto de Previdência do Estado do RS                          | RS  | state     | 18    | text    | Consulting and training on public pensions                   |
| c07 | Universidade Estadual de Maringá                                  | PR  | state     | 14    | text    | Specialised preventive and corrective maintenance            |
| c08 | Defensoria Pública do Estado do RS                                | RS  | state     | 25    | text    | Software support and consulting hours, 36 months             |
| c09 | CREA-RS                                                           | RS  | federal   | 10    | text    | Software licences, 36 months                                 |
| c10 | Ministério Público do Estado da Bahia                             | BA  | state     | 9     | text    | Receptionists for events                                     |
| c11 | Secretaria de Cultura de Pernambuco                               | PE  | state     | 10    | text    | Publication in the state official gazette                    |
| c12 | Município de São Luís                                             | MA  | municipal | 13    | text    | Graphic material                                             |
| c13 | CREA-GO                                                           | GO  | federal   | 17    | text    | Technical services for an awards ceremony                    |
| c14 | Justiça Federal de Primeira Instância                             | BA  | federal   | 12    | text    | Emergency cleaning services                                  |
| c15 | Secretaria da Saúde Pública do RN                                 | RN  | state     | 16    | text    | High-complexity laboratory tests                             |
| c16 | Secretaria dos Transportes Metropolitanos                         | SP  | state     | 25    | text    | Technical advisory on a train supply contract                |
| c17 | Fundação Florestal (Secretaria de Infraestrutura e Meio Ambiente) | SP  | state     | 13    | text    | River and sea transport with boat and crew                   |
| c18 | Município de Uruará                                               | PA  | municipal | 12    | text    | Machine hours                                                |
| c19 | Município de Porecatu                                             | PR  | municipal | 11    | text    | Institutional advertising                                    |
| c20 | Departamento Municipal de Limpeza Urbana                          | RS  | municipal | 13    | text    | Sorting of recyclable waste                                  |
| c21 | Estado do Ceará (DETRAN)                                          | CE  | state     | 18    | text    | Vehicle rental without driver                                |
| c22 | Comando da Marinha                                                | DF  | federal   | 9     | text    | Pay TV                                                       |
| c23 | Município de Cassilândia                                          | MS  | municipal | 15    | bad OCR | Catering                                                     |
| c24 | Município de Palmelo                                              | GO  | municipal | 5     | text    | Advertising                                                  |
| c25 | Município de Governador Valadares                                 | MG  | municipal | 9     | scanned | Postal and telematic services                                |
| c26 | Município de Cachoeirinha                                         | PE  | municipal | 9     | scanned | Advisory services                                            |
| c27 | Comando da Marinha                                                | RJ  | federal   | 14    | scanned | Corrective maintenance of a diesel generator                 |
| c28 | Estado do Rio de Janeiro                                          | RJ  | state     | 32    | scanned | Armed security guards                                        |
| c29 | Polícia Militar do Estado da Paraíba                              | PB  | state     | 16    | scanned | Veterinary care for dogs                                     |
| c30 | Secretaria da Administração Penitenciária                         | SP  | state     | 8     | scanned | Pest control                                                 |

"PDF" says whether the text can be read from the file (text) or must be read from the image (scanned). It was measured at selection time as characters per page; the extractor decides this per page.

## Reading the text

```bash
npm run contracts -- text
```

Writes `text/<id>.json` (not committed): the text of each page and how it was read. `src/extraction/pdf-text.ts` decides per page:

- **Text layer** for a born-digital page: exact and instant. This includes pages drawn over a full-page letterhead image (c19, the last pages of c13).
- **OCR** for a page that is a picture of paper: no text, an invisible OCR layer from another tool (c23), or an image over half the page with only a signature stamp as text (c29, c30). OCR runs locally with tesseract.js and the Portuguese model from npm, so no document leaves the machine to be read.

Measured on the 30 contracts (one OCR worker, on a laptop): 106 of 478 pages go to OCR, about 2.3 s each at render scale 3; the whole corpus takes about 4 minutes, and the born-digital contracts under 1 s each. Mean OCR confidence per contract is 82 to 93; it drops on signature pages, where digital signature stamps come out garbled (c27, page 14: 55). Reading c23 again fixed its letterhead ("Estaío [e *Lato Çrosso do Su[" became "Estado de Mato Grosso do Sul") and words such as "paÍa" and "en€argos".

## Adding a contract

```bash
npm run contracts -- discover --from 2026-12-01 --to 2026-12-01 --pages 2
```

```bash
npm run contracts -- add 21154554000113-2-000766/2026
```

`add` takes the file PNCP labels as the contract, checks it is a PDF, saves it as the next id and records it in `sources.json`. Then add a case with `status: "todo"` to `evals/extraction/contracts.json` (`answer-key.spec.ts` fails until there is one).
