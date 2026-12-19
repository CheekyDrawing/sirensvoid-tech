import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

if (process.env.ASTRA_RESTORE_ARCHIVED_RUNTIME !== "1") throw new Error("ARCHIVED_RUNTIME_DISABLED");
const filePath = path.resolve(process.argv[2] || "");
if (!filePath) throw new Error("PREVIEW_FILE_REQUIRED");
const bytes = await fs.readFile(filePath);
const name = `nostr-${crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.jpg`;
const remoteDir = "/var/www/sirensvoid/web/public/nostr-previews";
const remoteFile = `${remoteDir}/${name}`;

async function deploy(remotePath, payload) {
  await new Promise((resolve, reject) => {
  const child = spawn("tailscale", ["ssh", process.env.ASTRA_PREVIEW_SSH_TARGET || "CONFIGURE_SSH_TARGET", `install -d -o astra -g astra -m 0755 '${remoteDir}'; cat > '${remotePath}'; chown astra:astra '${remotePath}'; chmod 0644 '${remotePath}'`], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  let settled = false;
  const finish = (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    error ? reject(error) : resolve();
  };
  const timer = setTimeout(() => {
    child.kill();
    finish(new Error("NOSTR_PREVIEW_DEPLOY_TIMEOUT"));
  }, 30_000);
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  child.once("error", (error) => finish(error));
  child.once("close", (code) => finish(code === 0 ? null : new Error(`NOSTR_PREVIEW_DEPLOY_FAILED_${code}:${stderr.slice(0, 300)}`)));
  child.stdin.end(payload);
  });
}

await deploy(remoteFile, bytes);

const url = `https://sirensvoid.com/nostr-previews/${name}`;
const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(20000) });
if (!response.ok || !String(response.headers.get("content-type") || "").startsWith("image/")) throw new Error(`NOSTR_PREVIEW_VERIFY_FAILED_${response.status}`);
console.log(JSON.stringify({ mediaId: name, url }));
