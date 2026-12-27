# Security Policy

Mailbox is read-only by design: write operations are not wrapped or exposed, and channel-1 daemon tokens must be granted the `read` scope only.

## Sensitive material

The following must never be committed to this repository or attached to issues/PRs:

- Login QR codes or screenshots containing them
- Daemon tokens, API tokens, or database keys (`sns.db` raw keys / passphrases)
- Account data, `data/` directories, `sns.db` files, or exported Moments content
- Proxy addresses or credentials used to reach WeChat

Inject secrets via environment variables (`AGENT_WECHAT_TOKEN`, `MOMENTS_SNS_KEY`) or local config files that are git-ignored.

## Reporting

If you find a way for Mailbox to perform a write operation, leak credentials, or bypass the privacy filter, please open a GitHub issue with a minimal reproduction using synthetic data only. Do not include real account data.
