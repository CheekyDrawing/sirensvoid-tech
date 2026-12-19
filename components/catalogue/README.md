# Catalogue identities

These helpers identify full story text and ordered comic page lists, and group duplicate display cards without deleting their underlying records. A matching cover hash alone is not sufficient evidence that two comic chapters are the same.

`storyIdentity` normalizes Unicode and whitespace and includes the complete body and numbered parts. `sameComicIdentity` uses page lists or the original canonical source/collection/part fields. This is application identity logic, not a proof that two differently encoded media files have the same visual content.

Import `publicationIdentity.ts` from a TypeScript application or use Node 22.20+ with type stripping. The three tests are standalone cases recovered from the larger original catalogue integrity suite.
