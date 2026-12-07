# Autonomous OSMI runtime

The production runtime is the existing Render service `osmi-bitrix24-sales-handlers`, not a Codex automation. Codex is a development/setup client only. No Codex session, Mac, Obsidian vault, ChatGPT OAuth token or periodic agent task is a runtime dependency.

## Persistence and isolation

Proposed only; user declined this addition on 2026-12-07. No disk was created. Activation requires an alternative authorised durable store. A 1 GB persistent volume mounted at `/var/data` would hold SQLite receipts, exact approvals, bot cursors, source cursors and an encrypted OAuth token vault. Database path `/var/data/client-ops/state.sqlite`. Attach to the existing single-instance service; do not replace old environment values. Render documents a brief service interruption for disk-backed deployments. Public business documents remain at their original B24/Confluence/Google sources. This database is technical state, not a new user-facing document repository.

RPA59 was created empty during initial setup but is unnecessary for response/promise control. It is not a runtime dependency or a write target. All pre-existing RPA stays unchanged/read-only. Ordinary CRM updates, timeline comments and PM-approved tasks use their native entities. The API guard remains defense in depth.

## Direct Google connection

Internal Google Auth application `OSMI — продажи и проекты` in corporate project `serene-broker-487418-a0`. Web OAuth client created and its secret retained outside Git; no Google account grant/refresh token has been obtained for the server yet. Exact callback `https://osmi-bitrix24-sales-handlers.onrender.com/client-ops/oauth/google/callback`.

Individual authorised corporate identities connect separately. No domain-wide delegation, no copying Codex OAuth credentials. Minimum planned grants: OpenID/email, Gmail read and send, Calendar events and availability, Drive readonly. No Gmail deletion/archive, Drive write or Calendar deletion is used by the collectors. Sending from `info@osmi-it.ru` requires the separately confirmed connected sender identity/alias. Reading one mailbox or Drive does not establish access to everybody's.

Bot owner command issues a short-lived single-use OAuth state with PKCE. The callback validates state, expiration, verified email and the allowed corporate identity list before saving tokens. Refresh tokens are encrypted using a distinct server key; secrets never enter the repository, bot messages, redirects or logs.

## Other independent connections

- B24: existing dedicated integration277 and bot653, persistent event offset. PM mapping is explicit and owner-only.
- Kontur Tolk: existing corporate API token. Fetch recordings, actual attendance and transcript artifacts; private meeting delivery only after identity/attendance reconciliation.
- Contracts: read-only new/edited messages in existing B24 `chat49101`; publication date and source status are retained, no Diadoc API or new contract registry required.
- Telegram/MAX: dedicated client-group bot credentials and explicit membership. Do not reuse the personal Telethon account or unrelated staff bots. Messages create proposed actions; no client answer without the current PM's exact approval.
- ElevenLabs/Zadarma: direct account credentials, one inbound SIP number, Russian female voice tested in real phone quality. No automatic change to an unknown existing call route.
- Confluence: dedicated read-only application access, distinct from the Codex connector.

## Release gates

Bots, accounts and source subscriptions report `not_configured`, `connected_read_only`, `pending_processing`, `active` or `error` separately. Having a credential or collecting raw records does not count as a functioning agent. Pending model/context/material/PM dependencies hold only the dependent action. No inferred catalogue, prices or source coverage.
