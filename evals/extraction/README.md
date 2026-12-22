# Contract extraction: answer key

`contracts.json` holds what the extractor should read from each of the 30 contracts in `data/contracts/` (see its README for how they were chosen). Each case is written by hand from the PDF, never copied from a model output or from the PNCP registry, and checked field by field. The schema is `src/extraction/contract-schema.ts`; its field descriptions go into the extraction prompt, and the rules below say the same with the edge cases.

## Writing a case

1. Run `npm run contracts -- fetch` once, then open the PDF named in `file`.
2. Fill `expected` following the rules below. Write in `notes` why a field has the value it has whenever the contract is not plain: a conflict between two clauses, a value read from a table, a date that is only implied.
3. Set `status` to `done`. `npm test` runs `src/extraction/answer-key.spec.ts`, which checks each done case: a client and a provider, CNPJ and CPF check digits, end date after start date, rates between 0 and 100, each withheld tax once and backed by a withholding clause.

Cases with `status: "todo"` are skipped by the eval. `npm run eval:extraction` scores runs of `npm run extract` against the done cases; the main README, "Contract extraction", says how each field is scored.

## Rules by field

The general rule: **write what the contract states, not what the law implies.** If the contract does not say it, the value is `null` or an empty list, even when the answer follows from the law. The extractor is measured on reading, and a later step (the analysis agent) is where the law is applied.

| Field              | What to write                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contractNumber`   | The number as written in the heading or first clause: `"315/2026"`, `"2026.000026.44920.01"`. Not the process, bid or PNCP number.                                                                                                                                                                                                                                    |
| `signatureDate`    | The date the parties signed (witnesses do not count). With signatures on different days, the last one. A dated signature wins over a date written in the closing ("Belo Horizonte, 3 de novembro de 2026"), which is used only when no signature is dated. `null` if no date is written.                                                                              |
| `parties`          | The entities bound by the contract: the public body as **client**, the company as **provider**, and any **intervening** party (a support foundation, a managing body). Not the people who sign for them, not witnesses.                                                                                                                                               |
| `parties[].name`   | The name written next to its CNPJ or CPF in the qualification of the parties. "O Estado de Pernambuco, por intermédio da Secretaria de Esportes, CNPJ ..." is one party, named as written next to that CNPJ.                                                                                                                                                          |
| `parties[].taxId`  | No punctuation: digits, and capital letters in an alphanumeric CNPJ. The CNPJ written in the contract, even if PNCP lists another one. `null` if not written.                                                                                                                                                                                                         |
| `subject`          | One short sentence on what the provider must do. Free text: not scored field by field.                                                                                                                                                                                                                                                                                |
| `serviceLocations` | Municipalities where the contract says the service is performed (a clause on place of execution, the address of the unit served). Not the seat of the parties, not the venue of disputes (foro). Empty if the contract does not say.                                                                                                                                  |
| `totalValue`       | The total value of the contract as signed (valor global, valor total, valor estimado). For a price registration or an estimate, the value the contract calls its total. `null` if there is only a unit price.                                                                                                                                                         |
| `monthlyValue`     | Only a monthly value the contract states. Do not divide the total by the months.                                                                                                                                                                                                                                                                                      |
| `startDate`        | The first day of the term (vigência) when written as a date. "A partir da assinatura" with a signature date written in the contract: that date, with a note. "A partir da publicação": `null`.                                                                                                                                                                        |
| `endDate`          | The last day of the term when written as a date. Not computed from `startDate` and `termMonths`.                                                                                                                                                                                                                                                                      |
| `termMonths`       | The length of the term when stated in months ("12 (doze) meses"). A term in days or years: `null`, with the stated term in `notes`. Not the length of each phase or of the warranty.                                                                                                                                                                                  |
| `withholdings`     | Each tax the contract says **the client withholds** from its payments, named explicitly: ISS, IRRF, IRPJ, INSS, PIS, COFINS, CSLL, IBS, CBS. Write each tax as named: IRPJ is not IRRF. "Retenções na forma da IN RFB 1.234/2012" names IRRF, CSLL, COFINS and PIS only if the clause lists them. A rate only when the contract states it, in percent (`11` for 11%). |
| `taxClauses`       | One entry per clause and topic, with the clause or item number as written (`"8.3"`, `"Cláusula Sétima, Parágrafo Segundo"`). A clause about several topics gets one entry for each. Topics are below.                                                                                                                                                                 |

### Tax clause topics

| Topic                  | The clause says                                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `withholding`          | The client withholds taxes from payments, naming them or only "as the law requires".                                   |
| `price_includes_taxes` | The price covers all taxes, charges and contributions.                                                                 |
| `simples_nacional`     | Anything about the provider being under Simples Nacional (proof of the option, its effect on withholding, exclusion).  |
| `tax_regularity`       | The provider must prove or keep its good standing with the tax authorities (certidões negativas, regularidade fiscal). |
| `invoice`              | Requirements for the invoice (nota fiscal): when to issue it, what it must state, where to send it.                    |
| `tax_change_rebalance` | A change in taxes after the bid allows the price to be revised up or down.                                             |
| `tax_reform`           | IBS, CBS, Imposto Seletivo or the tax reform (EC 132/2023, LC 214/2025) by name.                                       |

Clauses about penalties, guarantees, social security of employees (except withholding) or labour obligations are not tax clauses here. A general clause on obligations that mentions taxes in passing ("arcar com todos os encargos trabalhistas, previdenciários, fiscais e comerciais") is `price_includes_taxes` only when it says the price covers them.

### Scanned contracts

c25 to c30 are scanned and c23 has a bad text layer. Write their key from the image, like the others: the extractor has to read them, and the key is what it should have read.
