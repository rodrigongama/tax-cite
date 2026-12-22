# data

Official legislation used as the TaxCite corpus, and public contracts for the contract extractor (`contracts/`, with its own README). Public text only, so it is safe to send to external LLM providers. Real client contracts never go in this folder.

- `raw/`: HTML exactly as downloaded from planalto.gov.br. Do not edit, convert or re-save these files.
- `sources.json`: manifest with the official URL, download date, SHA-256 and encoding of each file.
- `NOTES.md`: what the raw files look like and what the ingestion has to handle.

Integrity: `npm run ingest` checks each file against its SHA-256 in `sources.json` and fails if one differs.

The legislation is committed, unlike the contract PDFs: planalto.gov.br blocks automated downloads and its compiled texts change with every amendment, so the exact files cannot be fetched again. The contracts are immutable on PNCP and can (`npm run contracts -- fetch`).

The compiled texts change over time (LC 214/2025 was still being amended in 2026). To refresh a source, download it again, replace the file and update `downloaded_on` and `sha256` in `sources.json`.
