# Contributing

Thanks for your interest in Mailbox.

- **Read-only is the product boundary.** PRs that add sending, liking, commenting, posting, or any other write operation will not be merged.
- **No credentials, ever.** Never commit tokens, QR codes, account data, database files, database keys, proxy addresses, or screenshots containing any of these. Use placeholders in examples.
- Keep zero runtime dependencies (Node.js ≥ 18 standard library only) unless discussed in an issue first.
- Run `npm test` before opening a PR. New channel behavior needs tests with synthetic fixtures only — no real account data.
- Describe what you verified in practice and what remains unverified. Mock results must be labeled as mock.
