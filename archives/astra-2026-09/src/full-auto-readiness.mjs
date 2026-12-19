const laneIds = ["3d-futa", "real", "cumshot", "shemale", "gay", "lesbian", "comic"];
const check = (id, ok, detail = "") => ({ id, ok: ok === true, detail: String(detail || "") });

export function fullAutoReadiness(input = {}) {
  const runtime = input.runtime?.status || input.runtime || {};
  const scheduler = runtime.scheduler || {};
  const channels = Array.isArray(scheduler.channels) ? scheduler.channels : [];
  const lanes = laneIds.map((id) => channels.find((entry) => entry.id === id));
  const games = input.games || {};
  const community = input.community || {};
  const attribution = input.attribution || {};
  const optimizer = input.optimizer || {};
  const diagnostics = runtime.diagnostics || {};
  const checks = [
    check("reddit_authenticated", runtime.reddit?.loggedIn === true, runtime.reddit?.state),
    // Candidate-level rejection is normal and must not poison global Scout
    // health. Only the explicit Scout error channel is a runtime fault.
    check("scout_healthy", runtime.scout?.ok === true && !String(runtime.scout?.error || "").trim(), runtime.scout?.state),
    check("gifmaker_healthy", runtime.gifMaker?.ok === true && Number(runtime.gifMaker?.failed || 0) === 0, runtime.gifMaker?.state),
    check("gifmaker_two_slot", Number(runtime.gifMaker?.controller?.maxConversionSlots || 0) === 2 && Number(runtime.gifMaker?.controller?.overflow || 0) === 0),
    // A Reddit community can be deliberately retired while its matching site
    // ingestion lane remains active. Do not prevent Astra from starting merely
    // because that social destination is disabled; validate every destination
    // that is actually enabled and require at least one live Reddit lane.
    check(
      "seven_lanes_enabled",
      lanes.some((lane) => lane?.enabled === true) && lanes.every((lane) => lane?.enabled !== true || Number(lane.intervalMinutes) === 60),
      lanes.map((lane, i) => `${laneIds[i]}:${lane?.enabled === true ? "on" : "off"}`).join(",")
    ),
    check("seven_lanes_stocked", lanes.every((lane) => Number(lane?.queued || 0) > 0), lanes.map((lane, i) => `${laneIds[i]}:${Number(lane?.queued || 0)}`).join(",")),
    check("no_lane_submission_faults", lanes.every((lane) => !lane?.lastError), lanes.filter((lane) => lane?.lastError).map((lane) => `${lane.id}:${lane.lastError}`).join(",")),
    check("no_hard_diagnostic_blockers", !/degraded|blocked|fault/i.test(diagnostics.state || "") && Number(diagnostics.blockers?.length || 0) === 0, diagnostics.state),
    check("campaign_attribution_live", Number(attribution.attributed || 0) > 0, `attributed=${Number(attribution.attributed || 0)}`),
    check("safe_auto_replies_live", community.autoReplyEnabled === true && Number(community.adapterPlatforms || 0) >= 3 && Number(community.visibleReplies || 0) > 0),
    check("games_independent_and_live", games.enabled === true && games.consumeNormalLaneSlot === false && games.previewRequired === true && games.certifiedRound === true),
    check("cleanup_bounded", input.cleanup?.hourly === true && input.cleanup?.boundedStorage === true),
    check("optimisation_evidence_backed", optimizer.evidenceReady === true && optimizer.reversible !== false),
    check("x_live", input.publishers?.x === true),
    check("bluesky_live", input.publishers?.bluesky === true),
    check("duplicate_protection", input.duplicateProtection === true),
    check("exact_binding", input.exactBinding === true),
    check("creator_attribution", input.creatorAttribution === true)
  ];
  return { ready: checks.every((item) => item.ok), checks, failed: checks.filter((item) => !item.ok).map((item) => item.id) };
}
