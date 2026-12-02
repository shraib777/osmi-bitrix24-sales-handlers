# RPA57 cancellation and document preparation

Cancellation and owner comment notifications now have an independent REST queue
and a 10-second polling interval after each completed poll. Only active RPA57
items are scanned. Timeline reads are descending and incremental. This is a
polling interval, not a guaranteed completion SLA: stopping workflows and API
latency add time. Cancellation requires an explicit comment from the request
creator or administrator. It never completes approval tasks or deletes files.

The archive sweep still observes completed/cancelled cards for final files.
Document parsing cannot overwrite a card after its stage or input files change.

Document preparation handles all identified OSMI/Shraibman signature blocks,
including multiple blocks on one page and repeated blocks on different pages.
Scanned PDFs are rendered by isolated Poppler and recognized with local
Tesseract Russian/English models. Documents do not go to an external AI service.
Original signature and stamp images are loaded from existing private storage;
they are not synthesized or stored in this repository. Stamp diameter is 40mm.

All locations must pass confidence, geometry, free-space and existing-mark
checks before any output is published. Unclear scans, occupied locations,
existing electronic signatures and already marked sources require a clean or
clearer source/manual handling. The manager still reviews the generated package.
The EDO variant remains clean; the email variant contains the graphical marks.
The source PDF bytes and embedded source images are preserved.

The request creator receives new comments from others even when another role
owns the current task. This does not subscribe an administrator to every card.
Own replies and service messages are not duplicated; native mentions still work.

Automatic email delivery remains disabled pending the separately requested
mailbox password. This change contains no SMTP configuration or mail delivery.
