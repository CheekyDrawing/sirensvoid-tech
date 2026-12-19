"use client";

import { useState } from "react";
import HlsVideo from "./HlsVideo";
import { linkedMediaPreview } from "./linkedMediaPreview";

type Media = Record<string, any>;

function PreviewItem({ item, index, disabled, onRemove }: { item: Media; index: number; disabled: boolean; onRemove: () => void }) {
  const { kind, src, hlsSrc, poster } = linkedMediaPreview(item);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [hlsRequested, setHlsRequested] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const label = `${kind === "video" ? "Video" : kind === "audio" ? "Audio" : "Image"} ${index + 1}`;
  return <figure className="svLinkPreviewItem">
    <div className="svLinkPreviewCanvas">
      {!src || failed ? <div className="svLinkPreviewError" role="status">
        <strong>Preview unavailable</strong><span>Nothing has been published. Try again or remove this item.</span>
        {src ? <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>Retry preview</button> : null}
      </div> : kind === "video" ? hlsSrc ? hlsRequested ? <div className="svLinkPreviewHls" onErrorCapture={() => setFailed(true)}><HlsVideo key={attempt} src={src} hlsSrc={hlsSrc} poster={poster} controls playsInline preload="metadata" autoPause={false} /></div> : <div className="svLinkPreviewHlsPrompt">{poster && !posterFailed ? <img src={poster} alt={`${label} poster`} loading="lazy" onError={() => setPosterFailed(true)} /> : null}<button type="button" onClick={() => setHlsRequested(true)}>Load video preview</button></div> : <video key={attempt} src={src} poster={poster || undefined} controls playsInline preload="metadata" aria-label={label} onError={() => setFailed(true)} /> : kind === "audio" ? <audio key={attempt} src={src} controls preload="none" aria-label={label} onError={() => setFailed(true)} /> : <a href={src} target="_blank" rel="noopener noreferrer" aria-label={`Open full-size ${label.toLowerCase()}`}><img key={attempt} src={src} alt={`Linked ${label.toLowerCase()} preview`} loading="lazy" onError={() => setFailed(true)} /></a>}
    </div>
    <figcaption><span>{label}</span><div>{src ? <a href={src} target="_blank" rel="noopener noreferrer">Open media</a> : null}<button type="button" disabled={disabled} onClick={onRemove} aria-label={`Remove linked ${label.toLowerCase()}`}>Remove</button></div></figcaption>
  </figure>;
}

export default function LinkedMediaPreview({ items, disabled = false, onRemove, onClear }: { items: Media[]; disabled?: boolean; onRemove: (index: number) => void; onClear: () => void }) {
  if (!items.length) return null;
  return <section className="svLinkPreview" aria-label="Linked media previews">
    <header><div><strong>Review linked media ({items.length})</strong><p>Check each item before publishing. Videos play only when you press play.</p></div><button type="button" disabled={disabled} onClick={onClear}>Clear all</button></header>
    <div className="svLinkPreviewGrid">{items.map((item, index) => <PreviewItem key={`${item.mediaId || item.id || item.url || item.playbackUrl || "media"}-${index}`} item={item} index={index} disabled={disabled} onRemove={() => onRemove(index)} />)}</div>
    <style jsx global>{`.svLinkPreview{min-width:0;display:grid;gap:12px;color:#fff}.svLinkPreview>header{display:flex;align-items:start;justify-content:space-between;gap:12px}.svLinkPreview>header strong{font-size:14px}.svLinkPreview>header p{font-size:12px;line-height:1.5;color:#ffffff99;margin:4px 0 0}.svLinkPreview button{border:1px solid #ffffff25;border-radius:8px;padding:8px 10px;background:#ffffff0b;color:#fecdd3;font-weight:700;cursor:pointer}.svLinkPreview button:disabled{opacity:.45;cursor:default}.svLinkPreviewGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.svLinkPreviewItem{min-width:0;margin:0;overflow:hidden;border:1px solid #67e8f933;border-radius:10px;background:#07070a}.svLinkPreviewCanvas{display:grid;place-items:center;min-height:150px;background:#000}.svLinkPreviewCanvas>a{display:grid;width:100%;place-items:center}.svLinkPreviewCanvas img,.svLinkPreviewCanvas video{display:block;width:100%;height:240px;object-fit:contain;background:#000}.svLinkPreviewHls,.svLinkPreviewHlsPrompt{width:100%}.svLinkPreviewHlsPrompt{display:grid;place-items:center;gap:10px;padding-bottom:12px}.svLinkPreviewHlsPrompt button{margin:10px}.svLinkPreviewCanvas audio{max-width:100%;width:100%}.svLinkPreviewItem figcaption{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px;font-size:12px}.svLinkPreviewItem figcaption>div{display:flex;align-items:center;gap:10px}.svLinkPreviewItem a{color:#a5f3fc;font-size:12px}.svLinkPreviewError{display:grid;gap:8px;padding:18px;text-align:center;color:#ffffffb3;font-size:12px}.svLinkPreviewError strong{color:#fecaca}.svLinkPreviewError button{justify-self:center}@media(max-width:600px){.svLinkPreviewGrid{grid-template-columns:1fr}.svLinkPreviewCanvas img,.svLinkPreviewCanvas video{height:260px}}`}</style>
  </section>;
}
