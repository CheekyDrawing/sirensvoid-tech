type Media = Record<string, any>;

export function safePreviewUrl(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || /[\u0000-\u001f\\]/.test(raw)) return "";
  if (raw.startsWith("/") && !raw.startsWith("//")) return raw;
  try {
    const parsed = new URL(raw);
    return ["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : "";
  } catch { return ""; }
}

export function linkedMediaPreview(item: Media) {
  const id = String(item?.mediaId || item?.id || "");
  const mime = String(item?.mime || item?.contentType || item?.type || "").toLowerCase();
  const urls = Array.from(new Set([
    item?.playbackUrl, item?.url, item?.mediaUrl, item?.publicUrl, item?.signedUrl,
    item?.hlsManifestUrl, item?.manifestUrl, item?.manifest?.playbackUrl,
    item?.manifest?.hlsManifestUrl,
    id ? `/api/media/file?id=${encodeURIComponent(id)}` : "",
  ].map(safePreviewUrl).filter(Boolean)));
  const hlsSrc = urls.find(url => /\.m3u8(?:[?#]|$)/i.test(url)) || "";
  const isVideo = mime === "video" || mime.startsWith("video/") || /mpegurl/.test(mime) || urls.some(url => /\.(mp4|mov|m4v|webm|mkv|m3u8)(?:[?#]|$)/i.test(url));
  const isAudio = mime === "audio" || mime.startsWith("audio/") || urls.some(url => /\.(mp3|m4a|wav|ogg|opus)(?:[?#]|$)/i.test(url));
  const kind = isVideo ? "video" : isAudio ? "audio" : "image";
  const src = isVideo ? urls.find(url => /\.(mp4|mov|m4v|webm|mkv)(?:[?#]|$)/i.test(url)) || urls.find(url => url !== hlsSrc) || hlsSrc : urls[0] || "";
  const poster = [item?.posterUrl, item?.thumbUrl, item?.thumbnailUrl, item?.thumbnail, item?.poster, item?.previewUrl, item?.manifest?.posterUrl].map(safePreviewUrl).find(Boolean) || "";
  return { kind, src, hlsSrc, poster };
}
