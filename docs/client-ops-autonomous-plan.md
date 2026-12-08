# Autonomous OSMI runtime

The production runtime is the existing Render service `osmi-bitrix24-sales-handlers`, not a Codex automation. Codex is a development/setup client only. No Codex session, Mac, Obsidian vault, ChatGPT OAuth token or periodic agent task is a runtime dependency.

## Persistence and isolation

The user authorised this addition on 2026-12-07 after initially declining it. A 1 GB persistent volume at $0.25/month was created at `/var/data` on the existing service. It holds SQLite receipts, exact approvals, bot cursors, source cursors and an encrypted OAuth token vault. Database path `/var/data/client-ops/state.sqlite`. Attach to the existing single-instance service; do not replace old environment values. Render documents a brief service interruption for disk-backed deployments. Public business documents remain at their original B24/Confluence/Google sources. This database is technical state, not a new user-facing document repository.

RPA59 was created empty during initial setup but is unnecessary for response/promise control. It is not a runtime dependency or a write target. All pre-existing RPA stays unchanged/read-only. Ordinary CRM updates, timeline comments and PM-approved tasks use their native entities. The API guard remains defense in depth.

## Direct Google connection

Internal Google Auth application `OSMI — продажи и проекты` in corporate project `serene-broker-487418-a0`. Web OAuth client created; the first corporate identity is connected directly to the server and its refresh token is encrypted on the persistent disk. Gmail, Calendar and Drive reads have been verified independently. Exact callback `https://osmi-bitrix24-sales-handlers.onrender.com/client-ops/oauth/google/callback`.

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

## Dedicated inference connection (2026-12-07)

OpenAI API project `OSMI — продажи и проекты` has a distinct restricted Responses key, monthly key limit $10, retained only in protected local/Render configuration. A synthetic source test succeeded with structured outputs; no customer data was used in that probe. The user authorised a $10 total charge including tax; $8.33 API credit was bought, $1.67 tax. Existing account auto-reload settings were not changed.

The evidence processor uses Responses API, `store:false`, a fixed OpenAI origin, no redirects and no tools. Strict schema plus local validation rejects fabricated evidence quotations and execution fields. It preserves source ACLs and original deadline expressions. API errors expose only allowlisted codes. Authentication emails are excluded; long sources are held for chunking rather than silently truncated. Mail attachments/original signatures have not been reviewed, and coverage is recorded explicitly.

Paid calls have durable conservative token reservations, daily and lifetime caps. Defaults:100,000 tokens/day and500,000 lifetime; unknown results remain held for reconciliation, including interrupted requests after restart. Billing/access errors back off durably for an hour. Model source analyses are stored as `analyzed_context_pending`: this is not CRM mutation, participant delivery, task creation or client sending. These later business processors remain separate implementation work.

Activation verification: dedicated working bot responds, Google account tokens and source queue survive deployments, document publications and Tolk artifacts collect read-only. Calendar probe returned45 events and Drive probe one accessible file (contents excluded from diagnostics). Existing RPA processes remain untouched; new RPA59 has no runtime role. Phone line remains unconnected; only synthetic ElevenLabs preview tests are allowed before telephony acceptance.

Live-source evidence validation: the first transcript extraction was correctly held when a quote failed matching; no business effect followed. Version2 normalizes only whitespace and Unicode composition, preserving words, case and punctuation. It retains rejected output privately with the source ACL for review, exposes only match booleans/lengths in authenticated diagnostics, and keeps processing independent sources. It never silently accepts paraphrased evidence.

## Native Tolk outputs (user correction, 2026-12-07)

Direct inspection of the latest five meetings confirmed all three fields: transcriptionV2, shortSummaryV2 and protocolV2. Native summary chunks include thematic highlights. Protocol sections are protocolSum, protocolThemes, protocolResults and protocolNextSteps; tasks already contain task/responsible/deadline. These ready outputs are now the meeting-summary source, with their summary IDs, versions, ACL and original date expressions retained. Native outputs are not represented as independently verified transcript quotations.

Tolk meetings are excluded from the generic OpenAI summarizer. OpenAI remains for other sources and subsequent business interpretation. Full transcript use is reserved for targeted verification or missing context. Importing native protocol tasks does not create B24 tasks: PM approval and project/identity reconciliation still apply. Hidden outputs are held; in-progress outputs are revisited. A metadata-only SQLite projection imports native outputs without loading transcript bodies. The historical scan also checks the latest page so new meetings do not wait for history backfill.

Memory incident: unbounded sourceInbox body scans exhausted the original instance heap. The module was temporarily disabled to restore the primary service, then re-enabled after a metadata-only queue fix. A100MB backlog recovery passed in a64MB child-process heap. Existing source bodies were preserved.

## Attendee-only meeting delivery (2026-12-08)

The separate meeting bot supports /meetings and attendee-authorised /summary. Delivery uses ready Tolk protocol/highlights with complete split messages below the B24 limit. Before content leaves the server it rechecks the recording participant list, live employee status, identity by exact email/mobile or an explicit owner-confirmed account pair, and current native output visibility/content. Names alone grant no access. Mobile identifiers are persisted as keyed hashes, not plaintext numbers. One unavailable old profile does not block unrelated employees.

Automatic delivery starts from an explicit activation timestamp; history is searchable by its actual attendees without unsolicited archive broadcasts. Message-part receipts freeze unknown results across restarts. These notifications do not create project tasks or mutate CRM. Verified external email delivery still depends on the approved sender adapter. Anonymous attendees have no automatic identity inference.

Only the owner can issue /identity <Tolk key> <B24 user ID> in the working bot. Confirmed pairs remain bound to exact source/target account emails and active status. Two differing-email account pairs were explicitly approved by the owner in chat; configuration is applied through authentic private B24 owner commands.

## Approved sender validation

An authenticated sender probe sends one fixed technical email from the approved info@osmi-it.ru to the connected account itself. No client recipient, subject or body is accepted from ingress. MIME uses base64url and a unique persisted Message-ID. Verification reads the resulting sent message and rejects a rewritten From address. Known failures and unknown sends are not blindly repeated; unknown results reconcile using the unique Message-ID. The verification timestamp refers to the original send, not a later read. This validates the initial sender setup; it does not enable client mailing by itself.

## CRM evidence projection (2026-12-08)

The first CRM adapter resolves an external Gmail message through an existing CRM email activity with the same sender, subject and normalized full body, then reads that activity's deal bindings. It also verifies that the sender is a linked client contact/company. Names, similar subjects, one company contact and model-provided IDs do not choose a deal. Multiple bound deals, incomplete scans and missing links stay pending for context. Won/lost sales remain context-only for routine project email.

A preview revalidates the accepted analysis against the source, excludes quoted history from new assertions, and proposes filling an empty key-request field and a previously unknown budget band from an explicit project budget. The existing 3m scoring rules are reused; 2.5m pricing anchors, pilot/monthly budgets, ranges and changed existing budget bands are not silently promoted to new client facts. Manager decisions, sale amounts, stages, company/contact links and owner are outside this first adapter's write set.

`CLIENT_OPS_CRM_MODE=apply` enables the reviewed projection. The default is preview. Protected `/client-ops/v1/crm/queue` and `/client-ops/v1/crm/preview` expose reviewable proposals; they do not accept arbitrary target fields or writes. Before applying, the plan is rebuilt from current source, binding, schema and deal values. Successful field changes are read back, audited, documented in a separate timeline comment and reported privately to the current responsible manager. Unknown update/comment outcomes are never blindly replayed. A saved original plan supports completing a missing audit comment after a verified field update.

New inquiries without an existing CRM email binding, full meeting-to-deal interpretation, additional field mappings, stage movement and deal creation remain separate work. This adapter does not copy private meeting protocols into CRM.

## Confirmed model usage accounting

Every new model call reserves its conservative maximum before the paid request. Confirmed API usage settles that call once and releases its unused reservation. Timeouts/crashes keep the entire reservation. Daily/lifetime caps remain unchanged. A one-time legacy reconciliation requires either complete unique usage evidence for all attempts or reproducible evidence-v2 accepted requests with unchanged source versions. Partial reconciliation refunds only those individually proven requests; unresolved attempts stay charged.

Mail intent regression found during live preview: supplier marketing and conference invitations had been labelled client work. Evidence-v3 explicitly separates vendor offers, invitations, newsletters, job applications and service notifications. The CRM projector rejects those categories, excludes mailing-list headers and requires the current analysis version. Previously accepted client-mail classifications from older versions are requeued for bounded reclassification, retaining the old record and any unknown-attempt hold. CRM job receipts include analysis ID so revised classifications invalidate earlier cached decisions.

## Calendar availability in the working bot

The owner can request `/slots` (or `/slots <connected-account>` when several accounts are connected). The bot returns all continuous working windows of at least60 minutes during a seven-day horizon beginning D+2 or the next configured working day,10:00–18:00 Moscow time. A meeting can start anywhere within each returned window if its full hour fits. Holidays come from the configured working calendar.

Availability uses the existing Calendar free/busy scope and the primary calendar; no event titles, attendee lists or private event bodies are retrieved for this query. The entire requested range must be confirmed. Partial errors, missing timezone offsets and malformed intervals produce an unavailable result rather than invented free time. The protected `/client-ops/v1/google/availability` endpoint uses the same policy. This is read-only and creates no event or invitation; booking must recheck availability. Other staff calendars require their own authorised account and owner mapping before the bot exposes them.

## Incoming inquiries: first autonomous intake path (2026-12-08)

The intake worker starts from an explicit activation timestamp; old mail is context, not a bulk creation queue. Accepted current-version customer inquiries first resolve native CRM email bindings and verified same-thread receipts. Existing owners stay in place. Qualified replies after an actual OSMI sent message can advance only the initial Sales lead to reconnaissance (or target lead when the existing scoring qualifies it); managerial rejection and later stages remain intact. Missing budget never becomes zero and the 3m scoring policy is unchanged.

A fresh first-message inquiry without an existing binding waits 15 minutes for native info/webform integrations. Exact contact, company and lead lookup plus related-project checks precede any creation. A clear unmatched request creates one contact and one initial Sales deal using verified origin receipts. Current user questions are prepared from quoted evidence and verified CRM data; revenue is a research task, not a customer question. The timeline receives the qualification note, and the actual responsible manager gets a private report. Client sending stays disabled until the separate info sender is connected.

Attachments requiring review, an older unbound conversation, multiple possible projects or identity conflicts remain held for the context/document adapters, rather than creating duplicate or unsupported records. Contact/deal writes record intent before the request, verify readback and freeze unknown results. Remote origin receipts can reconcile a completed deal after a timeout; no blind creation retries occur. Current protected previews and queues expose these states without credentials.

## Tender notices and project messenger ingress (2026-12-08)

Tender notices from B2B-Center and Bidzaar are routed before generic mailing-list filtering, including previously stored copies. Sections/rows are parsed independently; only AI-related procedure titles become candidates. Procedure-native IDs deduplicate different email copies, tracking parameters are removed from canonical links, and notice text explicitly remains `email_notice_only`: it never proves documentation review. The first signed-in Bidzaar review independently verified that the current deadline can differ from an old notice and that requirement versions can differ between the main files and mandatory criteria. Automatic document access, completed review cards and deal-creation buttons remain further workflow work.

Telegram/MAX webhook receivers require separate provider secrets and accept group message/update contracts only. Unknown chats retain onboarding metadata without adding their conversation to corporate memory. Only server-bound projects accept source messages with project ACLs. Repeated updates and stale edits are discarded; bot/private-dialog traffic cannot feed project context. Received content stays `pending_project_processing` until the project analysis/identity dispatcher is connected. These endpoints create no task, send no client reply and cannot appoint a PM. Existing PM approval/timeout logic remains separate. Live messenger subscriptions/tokens have not been provisioned by this change.

Primary contracts: https://core.telegram.org/bots/api#setwebhook and https://dev.max.ru/docs-api/methods/POST/subscriptions .
