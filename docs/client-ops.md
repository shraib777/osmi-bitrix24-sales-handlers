# Client operations: first implementation

Branch `feat/client-operations-core` adds the shared control/approval module to the existing service. It does not duplicate or replace scoring, estimate calculation, legal processing or billing.

Mandatory user constraint added 2026-12-07: provision new dedicated RPA processes only. Existing RPA process definitions, stages, robots, fields, items and settings are read-only to this implementation. The API client blocks RPA writes unless the target type ID comes from the explicit new-process provisioning registry. Creation itself is a separate provisioning step; stage updates by stage ID are blocked until their ownership can be resolved safely. No existing legal RPA is a write target.

## Implemented

- Durable SQLite event receipts, entity links for requests, explicit PM mappings, versioned action proposals, approvals, audit trail and transactional outbox.
- Required working calendar with timezone, weekdays and holidays; time outside working windows does not count.
- A client message at 11:00 produces its first overdue reminder at 13:00, one repeat at 14:00, and a head notification at 15:00. Repeated client pings do not restart the clock.
- Short commitments use the sourced/internal control point, then PM status request, one repeat after a working hour, and head escalation after two working hours. No further hourly bursts; unresolved items generate at most one daily reminder per recipient.
- A sourced client-visible postponement cancels old queued pings and retains history. An approximate time is tagged `internal_interpretation`; it is never promoted to an exact client promise. Missing timing remains unknown.
- New incoming sales requests default to Mikhail. Project work requires an explicit PM assignment, editable only by the configured verified Mikhail user ID.
- Exact task/reply content and approver identity are hashed. New project tasks cannot execute before the current PM's OK. A changed PM or draft invalidates previous applicable approval. Duplicate approval creates one outbox operation.
- API timeouts or process interruption hold an action as `unknown`. They never trigger an automatic repeat of a possibly completed task/send. Delivery of its result report is a separate operation.
- Bot identity for private B24 cards; `/pending`, `/approve`, `/reject` and owner-only `/pm`. Private commands are accepted only from verified B24 Event.get data, never from arbitrary HTTP actor IDs or client group text.
- Authenticated normalized-event/proposal endpoints and disabled-by-default mounting in the existing server. A configuration failure leaves existing CRM/legal routes working.

This is the first shared module, not all eight completed agents. Current input is **normalized events from a trusted source adapter**. No language model classifies raw messages yet. Production Gmail/TG/MAX collectors, context retrieval/ACL evaluation, company research, material catalog, meeting delivery, tenders, follow-up letters, upsell, voice and full CRM updates remain to be implemented/connected. The external TG/MAX/email reply executor intentionally has no permissive fallback. It fails closed until an actual channel adapter is connected. Initial CEO project information cards and B24 employee-picker UI remain separate work; current PM assignment command is an administrative MVP.

## Configuration

Node.js >=22.16 is required **when this module is enabled** (`node:sqlite`). The existing server does not import SQLite while the module is disabled. SQLite is for one service instance on a persistent mounted volume; do not enable several writers on independent disks. Existing service has one instance; persistent volume readiness has not been verified/provisioned by this branch.

| Variable | Meaning |
| --- | --- |
| `CLIENT_OPS_ENABLED` | `true` enables the module; absent leaves it disabled |
| `CLIENT_OPS_MODE` | `observe` processes without external sends; `live` polls bot and dispatches approved effects |
| `CLIENT_OPS_OWNER_ID` | Verified Mikhail B24 ID; live read on 2026-12-07 returned `1` |
| `CLIENT_OPS_DB_PATH` | SQLite path on persistent storage, e.g. `/var/data/client-ops/state.sqlite` |
| `CLIENT_OPS_PERSISTENCE_CONFIRMED` | Must be `true` for live mode after storage verification |
| `CLIENT_OPS_CALENDAR_JSON` | Required explicit working calendar, e.g. `{"timeZone":"Europe/Moscow","startHour":10,"endHour":18,"weekdays":[1,2,3,4,5],"holidays":[]}`. Example values are fixtures, not a confirmed schedule for every PM. Per-employee calendars remain a prerequisite before broad rollout. |
| `CLIENT_OPS_INGRESS_TOKEN` | Dedicated random secret of at least 32 characters for trusted source adapters |
| `CLIENT_OPS_WEBHOOK_URL` | Dedicated approved B24 credential, kept outside Git/logs |
| `CLIENT_OPS_BOT_ID` | ID returned by bot setup |
| `CLIENT_OPS_BOT_TOKEN` | Random bot secret, at most 40 characters for B24 token-update compatibility |

The current existing default B24 key was checked read-only on 2026-12-07: its user is Mikhail (`ID=1`); `imbot.v2.Bot.register`, `tasks.task.add`, and `sonet_group.get` exist but are unavailable. An approved credential with bot/task/workgroup permissions is required. Do not copy a colleague's broadly privileged key or alter an unrelated integration.

After explicit approval, dedicated integration `277` was created for Mikhail with `im`, `imbot`, `user_basic`, `sonet_group`, `crm`, `task`, and `disk`. Bot and project method discovery passes. Legacy `tasks.task.getFields` returns 70 fields and `tasks.task.list` reads successfully. `method.get` still reports homonymous task methods unavailable because the catalog also includes REST 3.0 methods (`tasks` scope); setup validates the actual legacy read API and `task` scope instead of requesting unrelated broader permissions. No task write was used as an access probe.

`scripts/setup-client-ops-bot.mjs` defaults to dry-run. It checks user identity and method availability before any creation with `--apply`. Repeated bot registration uses a stable code; the bot token must be securely retained, not regenerated on every attempt. Do not print or commit it.

The official API uses `imbot.v2.Chat.Message.send`, not the legacy bot send method. Fetch cursor advancement is persisted only after durable processing. B24 retains this queue for 24 hours, so prolonged outages require a visible coverage warning and source backfill before claiming completeness.

## Routes and trusted input

- `GET /client-ops/health` reports mode/connection configuration; it is not proof every external permission has passed.
- `POST /client-ops/v1/events` accepts `{type:"incoming"|"response"|"promise",event:{...}}` with `Authorization: Bearer <ingress-secret>`.
- `POST /client-ops/v1/proposals` accepts exact task/reply content and source references with the same trusted-adapter authorization.
- There is no public HTTP endpoint that accepts `actorId` and approves/assigns on that claim alone. Identity comes from authenticated B24 bot polling.

An incoming event needs `source`, `accountId`, `id`, `version`, `requestId`, `projectId` (or null for sales), `channel`, `threadId`, `sourceRef`, `occurredAt`, and a boolean `requiresAction`. Duplicate IDs with changed content require a new version. A trusted normalizer must verify the source, permissions, actual author/participants and topic association. Source text never supplies internal admin commands.

Before a client-channel executor is enabled it must re-read the actual conversation, validate file/catalog permissions and report the real send result. The current module's version guards are not a substitute for that channel-specific refresh. Before a task is proposed, a task-source adapter must search existing tasks and link them instead of inventing a new one. Database deduplication alone does not establish that no human-created task exists in B24.

## Verification

`node --test test/test/client-ops*.test.mjs` exercises timing across weekends/holidays, repeated messages, postponement, wrong approvers, changed PM/draft, task idempotency, ambiguous outcomes, recovery, HTTP authentication, private bot identity, cursor replay and isolated module failure. Run `node --test` for all legacy tests too.

Live provisioning verified 2026-12-07: dedicated working bot `653` sent one technical status message to Mikhail (`1`); message `3106909` was verified by reading the same private dialogue. No client, colleague or project task was used for this smoke test. New RPA `59` was created empty, but the user questioned the need for it: timers and approvals do not require RPA. It is not a runtime dependency or a write target. Definitions and stage snapshots of all 15 pre-existing processes are unchanged. Existing RPA remains read-only; the defensive API guard remains. No RPA adapter is being connected.

No live source subscription, production deployment, real PM reminder, task creation or client send has been performed by this branch. Activating the module still requires confirmed persistent storage/runtime/working calendars and source adapters. Full local suite: 232 tests passed, including 37 client-operations tests.

## Official references checked 2026-12-07

- [Bot registration](https://apidocs.bitrix24.ru/api-reference/chat-bots/chat-bots-v2/imbot.v2/bots/bot-register.html)
- [Bot event fetch and cursor semantics](https://apidocs.bitrix24.ru/api-reference/chat-bots/chat-bots-v2/imbot.v2/events/event-get.html)
- [Event identity and command payload](https://apidocs.bitrix24.ru/api-reference/chat-bots/chat-bots-v2/imbot.v2/events/events.html)
- [Bot message send](https://github.com/bitrix24/b24restdocs/blob/main/api-reference/chat-bots/chat-bots-v2/imbot.v2/messages/chat-message-send.md)

## Direct provider connection prepared 2026-12-07

See `client-ops-autonomous-plan.md`. The user requires the target runtime to operate without Codex. Direct Google OAuth with encrypted offline refresh tokens, owner-only `/connectgoogle <allowed-email>`, `/status`, Gmail intake and Tolk/document-channel intake are implemented. Calendar event and Drive metadata adapters are also provided. Raw intake is explicitly `pending_processing`: this is not yet a full sales/project classifier, CRM updater or an email sender.

Optional variables: `CLIENT_OPS_GOOGLE_CLIENT_ID`, `CLIENT_OPS_GOOGLE_CLIENT_SECRET`, `CLIENT_OPS_GOOGLE_CALLBACK_URL`, `CLIENT_OPS_GOOGLE_ALLOWED_EMAILS` (comma-separated exact corporate identities), `CLIENT_OPS_TOKEN_ENCRYPTION_KEY` (base64 of 32 random bytes), `CLIENT_OPS_TOLK_BASE_URL`, `CLIENT_OPS_TOLK_TOKEN`, `CLIENT_OPS_DOCUMENT_SOURCE_ENABLED`. All remain behind the existing disabled-by-default module gate. Never copy Codex connector tokens into this configuration.

Live read-only source probes passed: 50 document-channel messages and 2 recent Tolk recordings with artifacts; no notifications, tasks or CRM writes were emitted. Attendance still requires B24 identity reconciliation before any full-summary delivery. The Google internal application and web client were created; account consent/token acquisition and API readiness still need end-to-end verification.

The user initially declined adding a paid persistent disk, then explicitly authorised it ("давай в рендере купим"). A 1 GB disk at `/var/data`, $0.25/month, was created on the existing Render service; its first deploy is being verified. The checked Render workspace has no Postgres instance. Do not silently use ephemeral SQLite, an unrelated demo database, a personal Telegram session or a Codex scheduled run as substitutes for the autonomous production system.

`GET /client-ops/v1/status` uses the ingress Bearer token and reports an installation identity, fresh process identity, queue counts and source health, without credential values. A stable installation ID across a fresh process is used for the restart persistence check.

## Live activation evidence (2026-12-07)

PR21 was merged as `770f9eb79cc4d9e056d7a513d9602b390ee182bb` and deployed on the existing Render service. Dedicated client-ops variables were added without replacing legacy variables. Node24.14.1 is confirmed by build logs. Both `/health` and `/client-ops/health` returned200, mode live. A private `/status` command round-trip was verified by a real bot reply.

A controlled redeploy retained installation identity and all100 queued source records while the process identity changed. The disk is `dsk-dcbe5bec6qcc73e020b0`, 1GB at `/var/data`. Google account `shraibman@myosminozhka.ru` separately authorised the server; direct Gmail collection fetched53 messages. Server refresh tokens stay encrypted in the persistent database. Google Calendar/Drive API services are enabled; the private probe route verifies their actual data access independently without exposing bodies or tokens.

Separate meeting bot655 is provisioned, without summary delivery. ElevenLabs agent `agent_9801m98p6wneffya89x5wq90g8c9` is configured private with Russian language and Sonya voice. No production phone routing is connected; the user explicitly requires isolated tests first. The saved Zadarma credential did not pass authentication and needs reconciliation. Telegram/MAX client bots, Confluence server access, inference/processing, business CRM updates, automatic client mail, tenders, upsells and reactivation are still pending implementation/connection. Raw intake is not represented as completion of these functions.
