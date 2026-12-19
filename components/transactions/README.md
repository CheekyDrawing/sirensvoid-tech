# Cross-process file transactions

`withFileTransaction(file, action, timeoutMs)` holds a Linux kernel `flock` while an asynchronous action runs. The kernel releases a process's locks when it exits; the helper does not steal a live writer's lock because it is old. Nested calls in the same async context reuse the held lock.

This requires Linux and `/usr/bin/flock`; it does not implement Windows locking. Every writer must use the same locking convention. The callback is responsible for safely writing its own data; this helper does not make a multi-file transaction atomic or provide rollback.

The independent-writer and crash-recovery tests run on Linux and are explicitly skipped on other platforms. They have not been run during this Windows recovery session.
