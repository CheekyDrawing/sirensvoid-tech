# Story and chapter evidence

`numberedStoryTitle(title, body)` parses chapter and part markers, including common word and Roman numeral forms.

`observedStoryLinks(html, base, textOf)` extracts same-origin links observed in supplied HTML. `resolveObservedStorySeries(options)` uses a caller-provided `loadHtml` function and evidence from linked pages to assemble a series or reject incomplete/conflicting evidence.

The resolver includes original source-specific path and byline rules. It is not a universal crawler. Supply authorized HTML and loading behavior, and adapt the rules for your own source. Its tests use fixtures and injected loaders; they do not crawl live sites.
