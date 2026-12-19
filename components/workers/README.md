# Worker health eligibility

`probeWorkerFilesystem(port, options)` checks the original workers' expected JavaScript asset, not just an HTTP success status. Its request function can be injected for tests.

`mayRecoverWorker(failed, peers, processRecords, recoveryHistory, now)` decides whether a known mature worker can be considered for recovery, requiring another healthy peer and respecting a cooldown. It does not restart a process.

This component deliberately retains SirensVoid's worker names, loopback ports, and asset signature. Adapt those together for another application. Tests cover HTML fallback responses, redirects, response size, timeouts, eligible peers, and cooldowns.
