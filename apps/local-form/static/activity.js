(() => {
  const el = id => document.getElementById(id);
  let current = null, history = [], connected = true;
  const clock = seconds => {
    seconds = Math.max(0, Math.floor(seconds || 0));
    return seconds >= 3600 ? `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  };
  window.jobProgress = job => job.status === 'completed' ? 100 : Math.min(99, Math.max(0, Number(job.progress_percent) || 0));
  function paint() {
    if (!current) { el('activity').hidden = true; el('viewerProgress').hidden = true; return; }
    const job = current, running = job.status === 'running', queued = job.status === 'queued';
    const percent = window.jobProgress(job), now = Date.now();
    const elapsed = running && job.started ? (now - Date.parse(job.started)) / 1000 : (job.elapsed_seconds ?? job.report?.elapsed_seconds ?? 0);
    const age = job.heartbeat_at ? Math.max(0, (now - Date.parse(job.heartbeat_at)) / 1000) : null;
    const stale = !connected || (running && age !== null && age > 12);
    el('activity').hidden = false;
    el('activity').className = `activity ${running ? 'running' : ''} ${stale ? 'stale' : ''}`;
    el('activityTitle').textContent = queued ? 'Waiting in queue' : running ? 'Generating your model' : job.status === 'failed' ? 'Generation stopped' : 'Model ready';
    el('activityPercent').textContent = queued ? '' : `${percent}%`;
    el('activityName').textContent = job.name;
    el('generationProgress').value = percent;
    const queue = history.filter(j => j.status === 'queued').sort((a,b) => a.created.localeCompare(b.created));
    el('activityStage').textContent = queued ? `Queue position ${queue.findIndex(j => j.id === job.id) + 1} · one model runs at a time` : job.stage;
    el('activityElapsed').textContent = queued ? 'Not started yet' : job.report?.derived_from ? `Copy saved in ${clock(job.report.postprocess_seconds)}` : `Elapsed ${clock(elapsed)}`;
    el('activityHeartbeat').textContent = !connected ? 'App connection lost · reconnecting…' : running ? (age === null ? 'Waiting for worker update' : stale ? `No heartbeat for ${clock(age)}` : `Worker running · checked ${Math.floor(age)}s ago`) : job.status === 'completed' ? 'Exports ready' : 'See generation log';
    const times = history.filter(j => j.status === 'completed' && !j.report?.derived_from && (j.engine || j.report?.engine?.toLowerCase()) === (job.engine || job.report?.engine?.toLowerCase())).slice(0,5).map(j => j.report?.elapsed_seconds).filter(Number.isFinite);
    el('activityHistory').textContent = running && times.length ? `Previous runs: ${clock(Math.min(...times))}–${clock(Math.max(...times))}. Complex subjects can take longer.` : job.status === 'completed' ? 'You can inspect the surface and download your model below.' : '';
    const viewerBar = el('viewerProgress');
    viewerBar.hidden = !(running || queued) || el('empty').hidden;
    viewerBar.value = percent;
  }
  window.updateActivity = (jobs, selected) => {
    history = jobs; connected = true;
    const chosen = jobs.find(j => j.id === selected);
    current = chosen && ['running','queued','failed'].includes(chosen.status) ? chosen : jobs.find(j => j.status === 'running') || jobs.find(j => j.status === 'queued') || chosen || jobs[0] || null;
    paint();
  };
  window.setActivityOffline = () => { connected = false; if (current) { el('activity').classList.add('stale'); el('activityHeartbeat').textContent = 'App connection lost · reconnecting…'; } };
  setInterval(paint, 1000);
})();
