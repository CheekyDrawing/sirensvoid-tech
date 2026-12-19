const check = (id, ok, detail = "") => ({ id, ok: ok === true, detail: String(detail || "") });
const values = (object) => Object.values(object || {}).map(Number);

export function phase9OperationalAssurance(input = {}) {
  const power = input.power || {};
  const workers = Array.isArray(input.workers) ? input.workers : [];
  const stock = input.laneStock || {};
  const site = input.site || {};
  const phase4 = input.phase4 || {};
  const attribution = input.attribution || {};
  const growth = input.growth || {};
  const retention = input.retention || {};
  const optimizer = input.optimizer || {};
  const lanes = ["3d-futa", "real", "cumshot", "shemale", "gay", "lesbian", "comic"];
  const noAttribution = Number(attribution.received || 0) === 0;
  const operatingChecks = [
    check("master_on", power.paused === false),
    check("platform_switches_independent", ["reddit", "x", "bluesky", "discord"].every((key) => typeof power[key] === "boolean")),
    check("workers_healthy", workers.every((item) => Number(item.failures || 0) === 0 && item.stale !== true), workers.filter((item) => Number(item.failures || 0) || item.stale).map((item) => item.name).join(",")),
    check("reddit_authenticated", input.redditAuthenticated === true),
    check("seven_lanes_stocked", lanes.every((lane) => Number(stock[lane] || 0) > 0), lanes.map((lane) => `${lane}:${Number(stock[lane] || 0)}`).join(",")),
    check("site_publication_verified", Number(site.verified || 0) > 0 && site.ok !== false, `verified=${Number(site.verified || 0)}`),
    check("repost_governance_clean", Number(phase4.violations || 0) === 0 && Number(phase4.uncertain || 0) === 0),
    check("growth_ledger_integrity", Number(growth.records || 0) > 0 && Number(growth.exactUrls || 0) === Number(growth.records || 0) && Number(growth.fingerprints || 0) === Number(growth.records || 0)),
    check("retention_fails_closed", !noAttribution || (retention.state === "collecting_evidence" && Number(retention.campaigns || 0) === 0)),
    check("optimizer_fails_closed", !noAttribution || (optimizer.evidenceReady === false && values(optimizer.laneBoosts).every((value) => value === 0))),
    check("rollback_complete", Object.values(optimizer.decisions || {}).every((item) => Boolean(item?.rollback)))
  ];
  const evidenceChecks = [
    check("phase4_clean_window_complete", phase4.complete === true, phase4.reason),
    check("campaign_attribution_live", attribution.ok === true && Number(attribution.received || 0) > 0, attribution.state),
    check("optimizer_evidence_ready", optimizer.evidenceReady === true),
    check("retention_evidence_active", ["active", "completed"].includes(retention.state))
  ];
  return {
    version: 1,
    checkedAt: new Date().toISOString(),
    safeToOperate: operatingChecks.every((item) => item.ok),
    evidenceBackedAutonomy: operatingChecks.every((item) => item.ok) && evidenceChecks.every((item) => item.ok),
    operatingChecks,
    evidenceChecks,
    operatingFailures: operatingChecks.filter((item) => !item.ok).map((item) => item.id),
    evidenceBlockers: evidenceChecks.filter((item) => !item.ok).map((item) => item.id)
  };
}
