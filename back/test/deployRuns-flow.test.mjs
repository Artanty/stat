// Logic test for fetchDeployRuns FLOW merge/provisional behavior (pool stubbed, no MySQL).
// Run: npx tsx test/deployRuns-flow.test.mjs
import { fetchDeployRuns } from '../core/deployRuns.ts';

// canned rows — newest-first, as ORDER BY id DESC would return
const rows = (list) => list.map((r, i) => ({ id: i + 1, isError: 0, workflow: null, commitMessage: null, steps: null, workflowRef: null, apiVersion: null, eventData: '', eventDate: '', ...r })).reverse();

let failed = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ' ' + extra}`);
  if (!cond) failed++;
};

const ev = (over) => ({ projectId: 'tik@github', namespace: 'back', ...over });

// --- case 1: flow group merged into subsequent master run of same project+namespace
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '1.0.43.0.0.1', commit: 'trig' }), steps: '["webhook-received","signature-verified","tag-parsed","prev-tag-resolved","namespaces-resolved"]' }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '1.0.43.0.0.1' }), steps: '["webhook-received","signature-verified","tag-parsed","prev-tag-resolved","namespaces-resolved","safe-version","dispatch"]' }),
    ev({ stage: 'MASTER_START', workflowRunId: '111', eventData: '1.0.43.0.0.1', commitMessage: 'trig' }),
    ev({ stage: 'MASTER_END', workflowRunId: '111', eventData: '1.0.43.0.0.1' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  check('case1: single merged run', runs.length === 1, JSON.stringify(runs.map(r => r.workflowRunId)));
  const r = runs[0];
  check('case1: not flowOnly', r.flowOnly === false);
  check('case1: stages has FLOW_START/FLOW_END', !!r.stages.FLOW_START && !!r.stages.FLOW_END, Object.keys(r.stages));
  check('case1: flow events precede master', r.events[0].stage === 'FLOW_START' && r.events[2].stage === 'MASTER_START', r.events.map(e => e.stage).join(','));
  check('case1: tag extracted from flow JSON', r.tag === '1.0.43.0.0.1', r.tag);
}

// --- case 2: flow group with NO subsequent run -> provisional flowOnly run
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '1.0.44.0.0.1' }), steps: '["webhook-received"]' }),
    ev({ stage: 'FLOW_ERROR', isError: 1, eventData: JSON.stringify({ tag: '1.0.44.0.0.1', error: 'safe api-version failed' }) }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  check('case2: one provisional run', runs.length === 1 && runs[0].flowOnly === true, JSON.stringify(runs));
  check('case2: workflowRunId is flow:<id>', runs[0].workflowRunId.startsWith('flow:'), runs[0].workflowRunId);
  check('case2: hasError', runs[0].hasError === true);
  check('case2: stages FLOW_ERROR present', !!runs[0].stages.FLOW_ERROR);
  check('case2: tag from JSON', runs[0].tag === '1.0.44.0.0.1', runs[0].tag);
}

// --- case 3: flow group for project A must NOT merge into project B's run
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '1' }) }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '1' }) }),
    { projectId: 'other@github', namespace: 'back', stage: 'MASTER_START', workflowRunId: '222', eventData: '1' },
    { projectId: 'other@github', namespace: 'back', stage: 'MASTER_END', workflowRunId: '222', eventData: '1' },
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  check('case3: two runs', runs.length === 2, String(runs.length));
  const flowRun = runs.find(r => r.flowOnly);
  const otherRun = runs.find(r => !r.flowOnly);
  check('case3: flow stayed provisional', !!flowRun && !!otherRun && !otherRun.stages.FLOW_START);
}

// --- case 4: flow group attaches to the EARLIEST subsequent run, not a later one
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '2' }) }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '2' }) }),
    ev({ stage: 'MASTER_START', workflowRunId: '301', eventData: '2' }),
    ev({ stage: 'MASTER_START', workflowRunId: '302', eventData: '3' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  const r301 = runs.find(r => r.workflowRunId === '301');
  const r302 = runs.find(r => r.workflowRunId === '302');
  check('case4: merged into 301 not 302', !!r301?.stages.FLOW_START && !r302?.stages.FLOW_START);
}

// --- case 5: run of a different namespace not a merge target
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', namespace: 'back', eventData: JSON.stringify({ tag: '4' }) }),
    ev({ stage: 'FLOW_END', namespace: 'back', eventData: JSON.stringify({ tag: '4' }) }),
    ev({ stage: 'MASTER_START', namespace: 'web', workflowRunId: '401', eventData: '4' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  check('case5: web run clean, flow provisional', runs.some(r => r.flowOnly) && !runs.some(r => r.workflowRunId === '401' && r.stages.FLOW_START));
}

// --- case 6: noy wake-and-callback recovery — FLOW_ERROR followed by a later
// FLOW_END (deferred dispatch landed) must not keep the run red
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '5' }) }),
    ev({ stage: 'FLOW_ERROR', isError: 1, eventData: JSON.stringify({ tag: '5', error: 'safe cold — deferred to noy' }) }),
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '5', deferred: true }), steps: '["deferred-resume"]' }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '5' }), steps: '["deferred-resume","safe-version","dispatch"]' }),
    ev({ stage: 'MASTER_START', workflowRunId: '501', eventData: '5' }),
    ev({ stage: 'MASTER_END', workflowRunId: '501', eventData: '5' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  const r = runs.find((x) => x.workflowRunId === '501');
  check('case6: one run, flow merged', runs.length === 1 && !!r, JSON.stringify(runs.map(x => x.workflowRunId)));
  check('case6: FLOW_ERROR cleared after later FLOW_END', !r.stages.FLOW_ERROR, Object.keys(r.stages));
  check('case6: hasError false', r.hasError === false);
  check('case6: FLOW_END kept', !!r.stages.FLOW_END);
}

// --- case 6b: the 2026-12-13 lang@back shape — defer-to-noy ERROR event id
// AFTER the resume's FLOW_END id (same flow execution, error is just the
// deferral notice). One START,START dedupe + END + ERROR + master pair:
// run.stages must not expose FLOW_ERROR (status derivations read it directly)
{
  const pool = { query: async () => [rows([
    ev({ id: 1, stage: 'FLOW_START', eventData: JSON.stringify({ tag: '1.0.7.0.0.0' }) }),
    ev({ id: 2, stage: 'FLOW_START', eventData: JSON.stringify({ tag: '1.0.7.0.0.0', deferred: true }) }),
    ev({ id: 3, stage: 'FLOW_END', eventData: JSON.stringify({ tag: '1.0.7.0.0.0' }), steps: '["deferred-resume","safe-version","dispatch"]' }),
    ev({ id: 4, stage: 'FLOW_ERROR', isError: 1, eventData: JSON.stringify({ tag: '1.0.7.0.0.0', deferred_to_noy: true, error: 'safe cold (total budget of 6000ms exhausted) — dispatch deferred to noy wake-and-callback' }) }),
    ev({ id: 5, stage: 'MASTER_START', workflowRunId: '49112240458', eventData: '1.0.7.0.0.0' }),
    ev({ id: 6, stage: 'MASTER_END', workflowRunId: '49112240458', eventData: '1.0.7.0.0.0' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  const r = runs.find((x) => x.workflowRunId === '49112240458');
  check('case6b: one run', runs.length === 1 && !!r, JSON.stringify(runs.map(x => x.workflowRunId)));
  check('case6b: recovered FLOW_ERROR not staged (ERROR id after END id)', !r.stages.FLOW_ERROR, Object.keys(r.stages));
  check('case6b: hasError false', r.hasError === false);
  check('case6b: FLOW_END kept', !!r.stages.FLOW_END);
  check('case6b: raw error event kept in log', r.events.some((e) => e.stage === 'FLOW_ERROR'));
  check('case6b: flow attempt also clean', !r.flowAttempts[0].stages.FLOW_ERROR, Object.keys(r.flowAttempts[0].stages));
}

// --- case 7: the production v0.0.19/v0.0.21 bug — a defer-resume flow pair of
// tag A must NOT hop onto tag B's card (positional merge hopped it before);
// each card is labeled by ITS OWN tag (ids mimic stat DB rows 142467-142485)
{
  const pool = { query: async () => [rows([
    ev({ id: 1, stage: 'FLOW_START', eventData: JSON.stringify({ tag: '19' }) }),
    ev({ id: 2, stage: 'FLOW_ERROR', isError: 1, eventData: JSON.stringify({ tag: '19', deferred_to_noy: true }) }),
    ev({ id: 3, stage: 'FLOW_START', eventData: JSON.stringify({ tag: '19', deferred: true }) }),
    ev({ id: 4, stage: 'FLOW_END', eventData: JSON.stringify({ tag: '19' }) }),
    ev({ id: 5, stage: 'MASTER_START', workflowRunId: '700', eventData: '19', commitMessage: 'trig+6' }),
    ev({ id: 6, stage: 'MASTER_END', workflowRunId: '700', eventData: '19' }),
    ev({ id: 7, stage: 'SLAVE_START', workflowRunId: '700', eventData: '19' }),
    ev({ id: 8, stage: 'SLAVE_END', workflowRunId: '700', eventData: '19' }),
    ev({ id: 9, stage: 'FLOW_ERROR', isError: 1, eventData: JSON.stringify({ tag: '21' }) }),
    ev({ id: 10, stage: 'FLOW_START', eventData: JSON.stringify({ tag: '21' }) }),
    ev({ id: 11, stage: 'FLOW_START', eventData: JSON.stringify({ tag: '21' }) }),
    ev({ id: 12, stage: 'FLOW_END', eventData: JSON.stringify({ tag: '21' }) }),
    ev({ id: 13, stage: 'MASTER_START', workflowRunId: '800', eventData: '21', commitMessage: 'capture: shapes' }),
    ev({ id: 14, stage: 'MASTER_END', workflowRunId: '800', eventData: '21' }),
    ev({ id: 15, stage: 'SLAVE_START', workflowRunId: '800', eventData: '21' }),
    ev({ id: 16, stage: 'SLAVE_END', workflowRunId: '800', eventData: '21' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  check('case7: exactly two cards', runs.length === 2, String(runs.length));
  const r19 = runs.find((r) => r.tag === '19');
  const r21 = runs.find((r) => r.tag === '21');
  check('case7: both tags present as labels', !!r19 && !!r21, runs.map((r) => r.tag).join(','));
  check('case7: card 21 labeled 21 not 19', r21?.tag === '21' && r21?.commitMessage === 'capture: shapes', `${r21?.tag}/${r21?.commitMessage}`);
  check('case7: card 21 flow attempts = 2 (orphan ERROR, then START,START dedupe, END)', r21?.flowAttempts.length === 2, String(r21?.flowAttempts.length));
  check('case7: card 21 latest flow attempt holds the master events', r21?.flowAttempts[1]?.attempts.length === 1, JSON.stringify(r21?.flowAttempts.map((f) => f.attempts.length)));
  check('case7: card 19 flow attempts = 2 (deferred + resume)', r19?.flowAttempts.length === 2, String(r19?.flowAttempts.length));
  check('case7: no card stays red', r19?.hasError === false && r21?.hasError === false, `${r19?.hasError}/${r21?.hasError}`);
}

// --- case 8: flow rerun of the SAME tag (trigger-latest) mints a NEW gh run id —
// still ONE card (no duplicates), two flow attempts, two master attempts
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '30' }) }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '30' }) }),
    ev({ stage: 'MASTER_START', workflowRunId: '900', eventData: '30' }),
    ev({ stage: 'MASTER_END', workflowRunId: '900', eventData: '30' }),
    ev({ stage: 'FLOW_RETRIGGER', eventData: JSON.stringify({ repo: 'tik', tag: '30' }), commitMessage: 'rerun flow' }),
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '30' }) }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '30' }) }),
    ev({ stage: 'MASTER_START', workflowRunId: '901', eventData: '30' }),
    ev({ stage: 'MASTER_END', workflowRunId: '901', eventData: '30' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  check('case8: ONE card for the rerun', runs.length === 1, String(runs.length));
  const r = runs[0];
  check('case8: both run ids on the card', r.runIds.length === 2 && r.runIds.includes('900') && r.runIds.includes('901'), JSON.stringify(r.runIds));
  check('case8: workflowRunId = latest run id', r.workflowRunId === '901', r.workflowRunId);
  check('case8: two flow attempts', r.flowAttempts.length === 2, String(r.flowAttempts.length));
  check('case8: flattened attempts = 2', r.attempts.length === 2, String(r.attempts.length));
  check('case8: flowRetriggered flag set', r.flowRetriggered === true);
  check('case8: action retriggered NOT set', r.retriggered === false);
}

// --- case 9: serf rerun (RETRIGGER, same run id) keeps one card, adds a master
// attempt, and the marker's tag is parsed from its runName
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '40' }) }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '40' }) }),
    ev({ stage: 'MASTER_START', workflowRunId: '950', eventData: '40' }),
    ev({ stage: 'MASTER_END', workflowRunId: '950', eventData: '40' }),
    ev({ stage: 'RETRIGGER', workflowRunId: '950', eventData: JSON.stringify({ project: 'tik@back', runId: 950, runName: 'Deploy tik@back | v40' }) }),
    ev({ stage: 'MASTER_START', workflowRunId: '950', eventData: '40' }),
    ev({ stage: 'MASTER_END', workflowRunId: '950', eventData: '40' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  check('case9: one card', runs.length === 1, String(runs.length));
  const r = runs[0];
  check('case9: retriggered flag set', r.retriggered === true);
  check('case9: RETRIGGER marker joined by runName tag', r.tag === '40' && r.stages.FLOW_START !== undefined, `${r.tag}`);
  check('case9: two master attempts under ONE flow attempt', r.flowAttempts.length === 1 && r.attempts.length === 2, `${r.flowAttempts.length}/${r.attempts.length}`);
}

// --- case 10: markers with no matching card still surface (flowOnly provisional),
// and a tagless master event keeps the legacy one-card-per-run-id grouping
{
  const pool = { query: async () => [rows([
    ev({ stage: 'MASTER_START', workflowRunId: '990', eventData: '' }),
    ev({ stage: 'MASTER_END', workflowRunId: '990', eventData: '' }),
    ev({ stage: 'MASTER_START', workflowRunId: '991', eventData: '' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  check('case10: legacy tagless runs stay separate cards', runs.length === 2, String(runs.length));
  check('case10: no card is flowOnly', runs.every((r) => r.flowOnly === false));
}

// --- case 11: serf rerun attempt 2 without slave events must NOT inherit
// attempt 1's SLAVE_START/END (no leakage from flowAttempt.stages), sets
// retriggered even if RETRIGGER marker was lost, and clears error if attempt 2 succeeds
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '43' }), eventDate: '2026-12-03T21:58:53Z' }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '43' }), eventDate: '2026-12-03T21:58:54Z' }),
    ev({ stage: 'MASTER_START', workflowRunId: '47212457469', eventData: '43', eventDate: '2026-12-03T21:59:11Z' }),
    ev({ stage: 'MASTER_END', workflowRunId: '47212457469', eventData: '43', eventDate: '2026-12-03T21:59:18Z' }),
    ev({ stage: 'SLAVE_START', workflowRunId: '47212457469', eventData: '43', eventDate: '2026-12-03T21:59:26Z' }),
    ev({ stage: 'SLAVE_ERROR', isError: 1, workflowRunId: '47212457469', eventData: '43', eventDate: '2026-12-03T22:00:18Z' }),
    // attempt 2: serf rerun (same runId, no RETRIGGER marker, no slave events yet)
    ev({ stage: 'MASTER_START', workflowRunId: '47212457469', eventData: '43', eventDate: '2026-12-03T22:02:52Z' }),
    ev({ stage: 'MASTER_END', workflowRunId: '47212457469', eventData: '43', eventDate: '2026-12-03T22:02:58Z' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  const r = runs[0];
  const f = r.flowAttempts[0];
  check('case11: flowAttempt.stages holds FLOW_* only (no SLAVE leak)', !f.stages.SLAVE_START && !f.stages.SLAVE_ERROR && !f.stages.MASTER_START, Object.keys(f.stages).join(','));
  check('case11: attempt 1 keeps its SLAVE_START/ERROR', !!f.attempts[0].stages.SLAVE_START && !!f.attempts[0].stages.SLAVE_ERROR);
  check('case11: attempt 2 has NO SLAVE stages', !f.attempts[1].stages.SLAVE_START && !f.attempts[1].stages.SLAVE_END && !f.attempts[1].stages.SLAVE_ERROR);
  check('case11: card stages do NOT leak attempt 1 slave', !r.stages.SLAVE_START && !r.stages.SLAVE_ERROR);
  check('case11: retriggered inferred from 2nd master attempt', r.retriggered === true && r.retriggeredAt === '2026-12-03T22:02:52Z', `${r.retriggered}/${r.retriggeredAt}`);
  check('case11: flowRetriggered stays false (1 runId)', r.flowRetriggered === false);
  check('case11: hasError cleared by passing attempt 2', r.hasError === false && f.hasError === false);
}

// --- case 12: 2 distinct runIds on same tag infers flowRetriggered even without
// FLOW_RETRIGGER marker, while defer-resume (1 runId) keeps flowRetriggered false
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '50' }), eventDate: '2026-12-03T21:56:43Z' }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '50' }), eventDate: '2026-12-03T21:56:45Z' }),
    ev({ stage: 'MASTER_START', workflowRunId: '1001', eventData: '50', eventDate: '2026-12-03T21:56:58Z' }),
    ev({ stage: 'MASTER_END', workflowRunId: '1001', eventData: '50', eventDate: '2026-12-03T21:57:04Z' }),
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '50' }), eventDate: '2026-12-03T21:58:53Z' }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '50' }), eventDate: '2026-12-03T21:58:54Z' }),
    ev({ stage: 'MASTER_START', workflowRunId: '1002', eventData: '50', eventDate: '2026-12-03T21:59:11Z' }),
    ev({ stage: 'MASTER_END', workflowRunId: '1002', eventData: '50', eventDate: '2026-12-03T21:59:18Z' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  const r = runs[0];
  check('case12: flowRetriggered inferred from 2 runIds', r.flowRetriggered === true && r.flowRetriggeredAt === '2026-12-03T21:58:53Z');
  check('case12: retriggered stays false', r.retriggered === false);
}

// --- case 13: RUNTIME_START (feat stat-event boot report) joins the deploy card;
// first boot wins the stage slot, endDate ignores sleep-wake re-boots (no re-sort)
{
  const pool = { query: async () => [rows([
    ev({ stage: 'FLOW_START', eventData: JSON.stringify({ tag: '60' }), eventDate: '2026-12-07T10:00:00Z' }),
    ev({ stage: 'FLOW_END', eventData: JSON.stringify({ tag: '60' }), eventDate: '2026-12-07T10:00:02Z' }),
    ev({ stage: 'MASTER_START', workflowRunId: '1100', eventData: '60', eventDate: '2026-12-07T10:00:10Z' }),
    ev({ stage: 'MASTER_END', workflowRunId: '1100', eventData: '60', eventDate: '2026-12-07T10:00:20Z' }),
    ev({ stage: 'RUNTIME_START', workflowRunId: '1100', eventData: '60', eventDate: '2026-12-07T10:00:35Z' }),
    ev({ stage: 'RUNTIME_START', workflowRunId: '1100', eventData: '60', eventDate: '2026-12-07T18:00:00Z' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  check('case13: one card', runs.length === 1, String(runs.length));
  const r = runs[0];
  check('case13: RUNTIME_START staged (first boot wins)', !!r.stages.RUNTIME_START && r.stages.RUNTIME_START.eventDate === '2026-12-07T10:00:35Z', r.stages.RUNTIME_START?.eventDate);
  check('case13: endDate ignores runtime re-boots', r.endDate === '2026-12-07T10:00:20Z', r.endDate);
  check('case13: hasError false', r.hasError === false);
  check('case13: attempt endDate also runtime-free', r.attempts[r.attempts.length - 1].endDate === '2026-12-07T10:00:20Z', r.attempts[r.attempts.length - 1].endDate);
}

// --- case 13b: RUNTIME_START without a run id attaches by its tag (eventData)
{
  const pool = { query: async () => [rows([
    ev({ stage: 'MASTER_START', workflowRunId: '1101', eventData: '61' }),
    ev({ stage: 'MASTER_END', workflowRunId: '1101', eventData: '61' }),
    ev({ stage: 'RUNTIME_START', eventData: '61' }),
  ])] };
  const runs = await fetchDeployRuns(pool, {});
  check('case13b: runtime joins by tag', runs.length === 1 && !!runs[0].stages.RUNTIME_START, JSON.stringify(runs.map(r => [r.tag, Object.keys(r.stages)])));
}

process.exit(failed ? 1 : 0);
