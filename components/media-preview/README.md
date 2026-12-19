# Linked media previews

`linkedMediaPreview.ts` normalizes media references and rejects unsupported URL schemes and credential-bearing URLs. `LinkedMediaPreview.tsx` displays image, audio, video and optional HLS previews with retry/removal controls. It does not upload or publish an item. Removal and clear actions are supplied by the parent application.

The components use React and JSX; add them to an existing React application and import `LinkedMediaPreview` from its file. The original application aliases were changed to relative imports. `HlsVideo.tsx` retains its original pinned external HLS loader and native-playback handling; review that loading behavior for your application's network policy. Styling is included through the original component's styled-JSX block, which requires a compatible toolchain or extraction into your stylesheet.

The 28 retained preview checks use injected React/JSX objects and synthetic URLs, not a live browser. Original whole-composer comparison checks were omitted because their matching original composer tree is not distributed with this component. Real browser playback, accessibility, and integration with another application's state need separate validation.
