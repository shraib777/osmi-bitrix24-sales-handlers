# RPA57: agreed review changes, 2026-12-01

Only the development process `Юридические документы — разработка` is enabled. Existing CRM scoring and estimate endpoints are unchanged.

## Decisions and route

Contract: request → AI preparation (still disconnected pending lawyer playbooks) / lawyer for Other → legal review → archive → manager's structural head → archive → client consent recorded by manager → archive → Anna prepares → archive → manager checks package → archive → Anna sends → GD signs in EDO if selected → Anna saves final package → closed.

A client revision is preserved and annotated without an LLM, returned to the lawyer, and passes through approvals again. Until business-change classification rules are supplied, every new legal version conservatively repeats head approval.

Questions are asked in the native feed with @mentions; keep the active task open. The negative action means actual rework, not a question. The author receives a notification for later comments by another employee even when the task belongs to another role. Historic comments are not replayed.

Invoice / act / both: standalone native RPA creation does not require a contract. The linked request shortcut becomes available only when current legal version has head and client approvals. The requesting employee remains the child author; their own structural head approves it. Anna prepares, manager checks, Anna sends. GD signs only in EDO.

## Fields

At creation exactly four global required fields: document type, counterparty legal entity name, client representative email, task/business description. Other additionally needs a document name. Addenda need a base contract file or reference. A special requested date is optional; stage SLA otherwise applies. Manager email is the server-reported author profile email.

Signing/exchange channel is optional initially. Manager may choose it; otherwise Anna chooses before package preparation. Business/legal approvals exclude this logistics choice. Package approval includes the channel, extracted address and both generated file variants.

## Document preparation

`LEGAL_DOCUMENT_PREP_ENABLED=true` enables a serial, isolated child process for each source. Approved original files are retained. For contract preparation the accepted text must match the frozen client/head-approved project. New text requires legal rework.

Sources: `CONTRACT_PACKAGE`, `INVOICE_FILE`, `ACT_FILE`. Outputs: `EMAIL_FILES` (PDF with original signature and stamp), `EDO_FILES` (clean PDF, only if EDO selected). Text is verified after drawing. The visible stamp circle is 40 mm. No image assets or credentials belong in this repository; assets are read from private Bitrix Disk and hash-checked using environment configuration.

DOCX tracked deletions are removed and tracked insertions accepted in a temporary copy before conversion; original DOCX and client redlines remain unchanged. LibreOffice conversion and native PDF parsing run in an isolated child with time/memory limits, so a malformed document cannot terminate the CRM HTTP process. Temporary files are removed.

Only an unambiguous signature block with free space is processed. Scanned files, existing electronic signatures, already marked files, unsupported formats and uncertain placement remain unchanged and show a business-language instruction to Anna. Supply a clean, readable source; no blind overlay or signature removal is attempted.

Contract email is extracted without an LLM. OSMI addresses are excluded. If no separate address is found reliably or addresses are ambiguous, the supplied client representative email is used without asking questions. File/version/page evidence is recorded. Recipient display deduplicates manager, client and contract addresses. SMTP and automatic email sending remain disabled: Anna sends manually.

## Version and delivery gates

Base contracts, original input attachments and outgoing variants are archived with content hashes. Every handoff saves immutable copies before the next task. Changes to source, facts or outgoing variants invalidate the appropriate approval; late exchange-channel selection invalidates only package approval. The immutable manager handoff receipt binds exact source IDs, derived IDs, channel, addresses and client evidence before Anna's sending transition.

Human-facing errors state the missing file/action or automatic retry; technical codes remain in service logs and immutable records. Missing act when both documents were requested is a business requirement, not a system failure.

## Runtime

Existing Render Node service, no new subscription. `npm install` runs `scripts/install-legal-converter.sh` only when preparation is explicitly enabled. It extracts official distro packages into `.legal-libreoffice/` without root installation. Set `LEGAL_SOFFICE_BIN` to that wrapper or an existing LibreOffice binary. A converter build failure must be fixed before enabling document-preparation gates.

`LEGAL_COMMENT_NOTIFICATIONS_ENABLED` is separate. Summaries remain disabled. Automatic email and client approval links remain out of scope. Generative AI requires the lawyer's actual templates and rules and is not enabled by these changes.
