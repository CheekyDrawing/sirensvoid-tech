# SirensVoid Tech

Reusable software recovered from SirensVoid and Astra, shared under the MIT license.

SirensVoid is no longer live. We built technology to operate it, and this repository preserves that work so other people can learn from it, reuse it, and build something new. Some names and review categories reflect the original adult-content community. No collected media or production data is distributed.

## Reusable components

Use Node.js 22.20 or later. Install the pinned development compiler, then run the checks:

```sh
npm ci
npm test
npm run check
```

These commands do not start the archived services, download models, or publish anything. TypeScript transpilation checks syntax; it is not a full semantic application build.

| Component | Use | Source and notes |
| --- | --- | --- |
| Intake ledger | Concurrent queue merges, retained identities, duplicate publication evidence, bounded downloads | [Intake](components/intake/README.md) |
| Publication policy | Fair job selection, uncertain claims and bounded retries | [Publication](components/publication/README.md) |
| Catalogue identities | Full-story and ordered-page-set identity without merging different chapters by cover alone | [Catalogue](components/catalogue/README.md) |
| File transactions | Cross-process Linux file locks with kernel-owned lifetimes | [Transactions](components/transactions/README.md) |
| Series evidence | Chapter titles and observed links without inventing missing URLs | [Series](components/series/README.md) |
| Worker health and deadlines | Asset-aware probes, recovery eligibility, task/page ownership and deadlines | [Workers](components/workers/README.md) |
| Media previews | React previews for linked images, audio, video and HLS, with draft removal/retry controls | [Previews](components/media-preview/README.md) |
| Review adapter | Distinguish review rejection from infrastructure failure | [Review](components/review/README.md) |
| Video enhancement orchestration | Bounded frame batches, chunk timing, audio preservation and output checks | [Video](components/video-enhancement/README.md) |

For example:

```js
import { selectComicPublications } from './components/publication/comic-publication-policy.mjs';
const work = selectComicPublications([
  { id: 'chapter-1', kind: 'comic', status: 'candidate', createdAt: '2026-01-01T00:00:00Z' }
], { limit: 1 });
console.log(work.map(item => item.id));
```

Original policy names, limits and field conventions remain in these components. Read their notes before adapting them. The video code has a separate Python/FFmpeg test workflow and requires an externally installed enhancement backend for real AI processing.

## Local Form application

[Local Form](apps/local-form/README.md) is our local image-to-3D workshop application and model adapters. It includes a serial queue, progress reporting, local viewer and export workflow. The reconstruction models are external projects. Setup scripts, source and fixture tests are included; model weights, upstream repositories, input images and generated output are excluded.

## Historical application integrations

| Archive | Preserved work | Status |
| --- | --- | --- |
| [Astra](archives/astra-2026-09/README.md) | Coordinator, curation, social/community integrations, ledgers and readiness checks | Historical September backend; matching dashboard and some workers not recovered |
| [Account lifecycle](archives/account-lifecycle/README.md) | Recovery window, session revocation, visibility, deletion claims and erasure integration | Old application dependencies required; fixture coverage is documented separately |
| [Catalogue integrity and backups](archives/catalogue-integrity/README.md) | Creator store, identity/ledger/index logic, backup script and original tests | Linux/site integration source; backup script not run during recovery |
| [Media delivery](archives/media-delivery/README.md) | Original media-serving and access/cache integration | Needs the old Prisma/database/application environment |
| [Enhancement integration](archives/video-enhancement-integration/README.md) | Worker/API/catalogue repair patches | Sanitized historical patches; surrounding integration still required |

The archives preserve source, not a supported recreation of the hosted site. Operator entry points have restoration guards where added, but those guards are not sandboxes and do not prevent imported dependencies from evaluating. No archived production operator was run during publication.

## Validation and recovery

See [validation](docs/VALIDATION.md), [provenance](docs/PROVENANCE.md), the [recovery map](docs/RECOVERY-MAP.md), and the [archive dependency inventory](docs/archive-dependencies.json). The [source manifest](docs/source-provenance.json) records original and distributed source hashes.

Production credentials, environment files, account databases, browser sessions, memories, publishing queues, logs, collected media, models, dependencies and private Git history are excluded.

[MIT](LICENSE) applies to the original code distributed here. External libraries, software, models and services retain their own licenses and terms.
