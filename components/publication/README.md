# Publication scheduling and retry policy

`selectComicPublications(items, options)` returns a bounded selection from an existing queue. It favors stale uncertain claims for reconciliation, then older eligible work. It does not perform publication or approve content.

`comicPublicationFailure(item, error, options)` returns bookkeeping changes: bounded retries for recognized technical failures, longer backoff for access restrictions, and terminal results for explicit content decisions. Unknown failures stop for inspection. Previously published or owner-rejected items are preserved.

Integrators must persist the returned changes and enforce their own review, authorization, claim ownership, and publication verification. Error names and status fields retain SirensVoid's conventions. The tests exercise those conventions with synthetic records.
