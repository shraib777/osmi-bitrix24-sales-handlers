# Actionable RPA57 error notifications

Errors now identify document type, counterparty, request title/number, workflow
stage (including the preceding human stage at a version handoff), the operation
that failed, next action, and responsible role. Managers are not asked to fix
technical integration errors. Missing files name the required document; manager
approval and manager-head approval remain separate decisions.

Only fixed operation names and classified causes are retained from REST
failures. Scope/auth errors require the integration administrator, limits and
server errors are described separately, and unknown causes are explicitly
unknown. Raw responses, arguments, URLs, credentials and exception text never
enter a notification. Labels cannot inject Bitrix notification markup.

The card warning and feed contain the same explanation. Notification links open
the request for details. Deduplication includes the operation/cause, persists
across worker restarts and retains conservative handling of an ambiguous send.
Direct error reporting also skips completed/cancelled requests. Automatic retry
cadence and the existing creator/administrator recipients are unchanged.

Recovery text confirms resumed processing, rather than asserting that a
particular document was processed when the original error concerned a feed or
service operation. SMTP delivery is a separate change and remains disabled.

Validation: 161 tests pass, including operation/cause retention without secret
leakage, clear roles, absent file guidance, cancellation pending status, field
markup escaping, restart deduplication and closed-request guards.

Error-family reference: https://apidocs.bitrix24.com/error-codes.html
