# Automatic RPA57 document email

Sender notifications@osmi-ai.ru is registered as an SMTP sender in Bitrix24.
The existing Render worker performs guarded delivery and records each attempt
on Bitrix Disk. Runtime AUTH was verified without sending a message. Credentials
are stored only in Render and the authorized Bitrix SMTP configuration.

TO contains the supplied client/contract contacts; CC contains manager and
accountant, deduplicated across both. Reply-To contains every participant,
excluding the unmonitored technical sender. The text asks recipients to preserve
all participants and use Reply all. The configured recipients and source files
are fixed by a manager approval receipt, including manager email. Only verified
archived EMAIL_FILES are attached; clean EDO_FILES are never sent by email.

Email-only routes send after manager approval and advance automatically. EDO
routes wait for Anna upload confirmation, then send email before the GD task.
Paper routes send email automatically and retain Anna paper handling. Manual
invoice/act preparation and every manager/head approval remain unchanged.

Every SMTP attempt has durable envelope, intent and outcome records. Unknown
outcomes are held without blind retry. Definite rejection is retried up to three
times with five-minute spacing; partial delivery retries only rejected addresses.
Creator/admin cancellation and changed approval inputs block sending. Only
server acceptance is claimed, never inbox delivery or reading.

Notification changes, fast cancellation, OCR and multi-block marking remain
present after merging the prepared email implementation onto current main.
Activation remains off until native route and controlled delivery checks pass.
