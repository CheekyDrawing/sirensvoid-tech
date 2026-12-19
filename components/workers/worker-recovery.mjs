// Never release a shared slot while abandoned work can still mutate state.
export function canonicalRecoveryWaitStarted(candidate, now = Date.now()) {
  const started = Date.parse(candidate.canonicalRecoveryWaitStartedAt || '') || now;
  if (now - started > 30 * 60_000) throw new Error('SITE_FIRST_CANONICAL_PROCESSING_TIMEOUT');
  return new Date(started).toISOString();
}

export async function runFailClosedDeadline(name, task, timeoutMs, {
  graceMs = 60_000,
  terminate = () => process.exit(75),
  onTimeout = () => {},
} = {}) {
  let expired = false;
  let killTimer;
  const error = new Error(`WORKER_HARD_TIMEOUT:${name}:${timeoutMs}`);
  const timer = setTimeout(() => {
    expired = true;
    // This is diagnostic only; a slow logger must not defeat the watchdog.
    Promise.resolve().then(() => onTimeout(error)).catch(() => {});
    killTimer = setTimeout(terminate, graceMs);
  }, timeoutMs);
  try {
    const result = await task();
    if (expired) throw error;
    return result;
  } catch (cause) {
    throw expired ? error : cause;
  } finally {
    clearTimeout(timer);
    clearTimeout(killTimer);
  }
}

export async function closeOwnedPage(page) {
  if (!page) return;
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(() => page.close()).catch(() => {}),
      new Promise(resolve => { timer = setTimeout(resolve, 2_000); }),
    ]);
  } finally { clearTimeout(timer); }
}

// Open a dedicated page. Never navigate or close a publisher's shared page.
// Expiry closes only this page; late context/page creation cannot start work.
export async function withOwnedPage(openPage, task, timeoutMs = 90_000) {
  let page;
  let expired = false;
  const assertActive = () => {
    if (expired) throw new Error('OWNED_BROWSER_DEADLINE');
  };
  const timer = setTimeout(() => {
    expired = true;
    void closeOwnedPage(page);
  }, timeoutMs);
  try {
    page = await openPage();
    assertActive();
    page.setDefaultTimeout?.(30_000);
    const result = await task(page, assertActive);
    assertActive();
    return result;
  } finally {
    clearTimeout(timer);
    await closeOwnedPage(page);
  }
}
