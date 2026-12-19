# Review result adapter

`reviewVaultForVip(file, lane, reviewLocalMediaForLane)` wraps a caller-supplied media review function. Recognized content rejections become explicit negative review results. Infrastructure failures remain exceptions so a queue can retry them rather than treating them as content decisions.

The original source-evidence option and error vocabulary are retained. The adapter does not establish rights, verify source evidence itself, load a model, or decide review criteria. Adapt its contract before using it outside the original workflow. The tests use injected fake reviewers and no media files.
