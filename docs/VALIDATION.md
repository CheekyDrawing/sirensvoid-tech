# Validation of the expanded recovery collection

Checked on Windows with Node 22.20.0 and the existing Python 3.10 Local Form environment. Dependency installation for the JavaScript checks used the pinned TypeScript 5.9.3 development dependency. The original application databases, credentials, browser profiles and media were not used.

| Check | Observed result | Limit |
| --- | --- | --- |
| Root component test runner | 49 tests passed, 2 explicitly skipped, no failures | The runner counts the preview fixture script as one test; that script contains 28 passing checks |
| Linux kernel-lock tests | 2 skipped on Windows | Cross-process locking and crash release still need execution on Linux with `/usr/bin/flock` |
| Local Form API/progress tests | 9 passed in an isolated temporary data root | No GPU generation, model download, fresh setup or browser rendering test |
| Video orchestration tests | 5 passed using generated synthetic media and injected CPU/OpenCV resizing | No Real-ESRGAN model invocation or perceptual-quality claim |
| Historical account session suite | Passed with mocked application dependencies | No real account, authentication service or database |
| Historical account due-worker suite | Passed with mocked database, ticket, mail and child-process effects | No real deletion or service execution |
| JavaScript and TypeScript source | Syntax checked; reusable component relative imports checked | Transpilation is not semantic application type checking; historical missing imports remain inventoried |
| Python source | Parsed without execution | Does not establish that optional upstream modules are installed |
| PowerShell launcher/setup source | Parsed without execution | No package install, model download or launcher startup was performed |

The 1,056-frame timing test, short-audio test and silent fractional-frame-rate test passed. They validate orchestration and media preservation on synthetic fixtures, not enhancement quality on real videos.

The historical Astra, account erasure, media server, catalogue backup, integration patches, PostgreSQL fixture suite and full old-site builds were not run end to end. No revived hosted service is claimed. The larger lifecycle fixture suite needs its original native/application dependencies and was not run here; its source is retained for future restoration.

Before uploading, the prepared source is checked for credential patterns, private network addresses, personal paths, unexpectedly included binary/runtime files, and matches against sensitive values in the locally available Astra configurations. This is a source-publication review, not a security audit of the software.
