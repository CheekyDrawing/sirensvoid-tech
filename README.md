# SirensVoid Tech

Reusable software recovered from SirensVoid and Astra, shared under the MIT license.

SirensVoid is no longer live. We built a lot of technology to operate it, and this repository preserves useful parts so other people can learn from them, reuse them, and build something new.

This first collection includes five independently testable components and a historical Astra backend. It is a source recovery project; it does not recreate the former hosted service.

## Start with the components

Use Node.js 22.20 or later. The components use Node's built-in modules; no dependency installation, service account, or model download is needed for their tests.

```sh
npm test
npm run check
```

| Component | What it helps with | Where to start |
| --- | --- | --- |
| Intake ledger | Merge concurrent queue updates, retain history, recognize already published content, and bound download sizes | [Intake](components/intake/README.md) |
| Publication policy | Prioritize old jobs, reconcile uncertain claims, and distinguish retries from terminal decisions | [Publication](components/publication/README.md) |
| Series evidence | Match chapter titles and observed links without inventing missing chapter URLs | [Series](components/series/README.md) |
| Worker health | Check that a web worker serves its expected asset and decide whether recovery is eligible | [Workers](components/workers/README.md) |
| Review adapter | Keep a review rejection distinct from an infrastructure failure | [Review](components/review/README.md) |

For example, the publication policy can choose eligible work from your own queue:

```js
import { selectComicPublications } from './components/publication/comic-publication-policy.mjs';

const work = selectComicPublications([
  { id: 'chapter-1', kind: 'comic', status: 'candidate', createdAt: '2026-01-01T00:00:00Z' }
], { limit: 1 });

console.log(work.map(item => item.id));
```

The policies retain original names and some SirensVoid conventions. Read each component's notes before adapting it.

## Astra source archive

[The Astra archive](archives/astra-2026-09/README.md) contains the backend and its nine companion modules recovered from the September PC retirement backup. It includes curation, community management, publishing integrations, a growth ledger, bounded optimization, and operational readiness logic.

The archive is historical integration code. The matching dashboard, some external workers, and the original dependency lockfile were not recovered with it. It is not a supported standalone application. Starting the archived service requires an explicit opt-in; ordinary checks never launch it.

The reusable components come from later October and November snapshots. They have not been merged into the older archived backend.

## Recovery and provenance

- [Recovery map](docs/RECOVERY-MAP.md): other SirensVoid technology identified for future extraction.
- [Provenance and changes](docs/PROVENANCE.md): where this collection came from and what was changed.
- [Source manifest](docs/source-provenance.json): source and distributed file hashes.

Production configuration, credentials, account databases, browser sessions, memories, queues, logs, media, and the original private Git history are excluded. The original service supported an adult-content community; some source names and review categories reflect that context. No collected media is distributed.

## License

[MIT](LICENSE) for the original code in this repository. External libraries, services, and models keep their own licenses and terms.
