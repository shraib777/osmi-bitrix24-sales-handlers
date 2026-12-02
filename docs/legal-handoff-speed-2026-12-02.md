# RPA57 handoff latency

Handoffs previously shared a serial REST queue with periodic archive scans and the five-second priority scan included completed billing cards. Archival repeatedly searched the same item folder and loaded the same record metadata. Manager approvals could therefore wait minutes behind unrelated requests.

The legal worker now uses one priority queue (800 ms minimum between HTTP starts), shared by archival, handoffs and comment/cancellation control. Cancellation has highest priority, handoffs next, background scans last; eight-request burst fairness prevents starvation. Writes already in flight are never interrupted or automatically replayed. A background capture yields between files when a handoff for that card is queued. Completed cards remain in the periodic audit but are excluded from the fast scan; billing links are still refreshed after handoff and by the periodic worker.

An operation-local archive view loads the complete paginated folder index once. Existing source/history JSON metadata and referenced blob metadata use read-only batches of at most 25 `disk.file.get` subrequests. JSON content is cached only within that operation (8 MiB budget); file bytes and hashes are still read/verified for every forced handoff. New uploads always bypass cached metadata for verification. A fresh operation and a process restart rebuild the view from Bitrix Disk. SMTP approval/intent/outcome checks run outside this view.

No change to the required files, current-input fingerprint checks, immutable approval receipts, snapshot verification, cancellation authority, lease checks or next-stage ordering. The lease is checked directly against Bitrix before writes. No change to RPA11/RPA49, SMTP recipients, AI, storage location, service plan or resource count. Batch reduces HTTP round trips; it does not bypass Bitrix resource limits.

Validation: full tests, plus regressions for corruption between transfers, scope cleanup, batch failure handling, background yielding, priority/fairness and shared spacing. A synthetic four-file manager handoff uses 17 instead of 45 REST HTTP requests in the in-memory comparison; this is a request-count benchmark, not a live latency guarantee. Actual Bitrix timings are recorded separately after deployment. Only synthetic requests may be used for acceptance, and no real EDO signing is part of this test.

Official batch reference: https://apidocs.bitrix24.com/settings/how-to-call-rest-api/batch.html

Follow-up: reuse one fresh RPA history view for already-indexed copies and verify all those history links again after capture. New history writes still refetch the current card. Publish approval keys atomically with the verified handoff receipt pointer when summaries are disabled; the next stage is still a separate checked write. This removes repeated reads and one premature approval-key write.
