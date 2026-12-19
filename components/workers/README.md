# Worker health eligibility

`probeWorkerFilesystem(port, options)` checks the original workers' expected JavaScript asset, not just an HTTP success status. Its request function can be injected for tests.

`mayRecoverWorker(failed, peers, processRecords, recoveryHistory, now)` decides whether a known mature worker can be considered for recovery, requiring another healthy peer and respecting a cooldown. It does not restart a process.

This component deliberately retains SirensVoid's worker names, loopback ports, and asset signature. Adapt those together for another application. Tests cover HTML fallback responses, redirects, response size, timeouts, eligible peers, and cooldowns.

`worker-recovery.mjs` additionally contains bounded worker deadlines and ownership of a dedicated browser page. A timed-out task retains its shared slot while it can still mutate state. Its default hard recovery callback exits the process, so supply an appropriate `terminate` policy for your host. The browser helper closes only its owned page and rejects late results. Six extracted tests cover these behaviors with fake tasks and pages; server-specific canonical-manifest integration tests remain outside this extraction.
