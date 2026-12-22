# Internal Word drafts

When legal intake is enabled, a review copy can be prepared before the existing lawyer task. Set LEGAL_WORD_DISABLED=true to disable new drafts while retaining analysis. The optional single-file AI_DRAFT field must be separate from the lawyer and delivery fields and excluded from creation. Only the original legal project can enter the existing approval route. The output never authorizes sending, signing, training or approval.

Form files reside directly in the verified private archive under review-form-<kind>-<sha256>.docx. Release checks must pin the complete file and the paragraph map together. Reject unknown bytes before opening the document. Keep templates, their sources, customer data, returned documents, and private rule packages out of this repository. A failed form lookup leaves the ordinary human workflow available.

Before publication the draft bytes are saved by digest in the item folder. The card is re-read and its file is verified before handoff. The manifest ai-<id>.json links this copy to the analysis input. When the existing archiver observes a corresponding legal project in the same context, pair-<draft-id>-<review-id>.json records both immutable blob identifiers and hashes. Files uploaded by people must never be automatically replaced. Previous files remain in the private archive after intake changes. A missing or mismatched receipt requires investigation. Do not treat an unmatched file as a supervised example.

Run npm test. In a private checkout also verify all pinned templates, render the internal examples, validate comment anchors and test the administrator-only path without entering the client or delivery stages.
