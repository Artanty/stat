import type { Pool } from 'mysql2/promise';

export interface EventRow {
  id: number;
  projectId: string;
  namespace: string;
  stage: string;
  isError: number;
  eventData: string;
  eventDate: string;
  [key: string]: unknown;
}

// RUNTIME_START = the deployed backend booted (feat stat-event fires it from the
// runtime's init phase) — the run's terminal green event, matched to the card by
// its serf-injected identity envs (projectId/namespace/tag/eventData, run id when present)
export const DEPLOY_STAGES = ['FLOW_START', 'FLOW_END', 'FLOW_ERROR', 'MASTER_START', 'MASTER_END', 'MASTER_ERROR', 'SLAVE_START', 'SLAVE_END', 'SLAVE_ERROR', 'RUNTIME_START'] as const;
export type DeployStage = (typeof DEPLOY_STAGES)[number];

export interface DeployEventDto {
  id: number;
  projectId: string;
  namespace: string;
  stage: string;
  workflow: string | null;
  isError: number;
  eventData: string;
  eventDate: string;
  steps: string[];
  commitMessage: string | null;
  workflowRef: string | null;
  apiVersion: string | null;
  runUrl: string | null;
  error: string | null;
}

// one master execution attempt — a retriggered GitHub run re-runs the whole
// workflow under the SAME workflowRunId, so every MASTER_START after the first
// opens a new attempt (level 2 of the run timeline)
export interface DeployAttemptDto {
  startDate: string;
  endDate: string;
  hasError: boolean;
  stages: Partial<Record<DeployStage, DeployEventDto>>;
  events: DeployEventDto[];
}

// one flow execution (level 1): the webhook-side run — tag parsing, namespace
// resolution, serf dispatch — incl. its master attempts. A /trigger-latest
// rerun opens a new one; a defer-resume (noy wake-and-callback) opens a new
// one after the deferred FLOW_ERROR closed the previous
export interface DeployFlowAttemptDto {
  startDate: string;
  endDate: string;
  hasError: boolean;
  stages: Partial<Record<DeployStage, DeployEventDto>>;
  events: DeployEventDto[];
  attempts: DeployAttemptDto[];
}

export interface DeployRunDto {
  // latest real (GitHub Actions) run id merged into this card; `flow:<firstEventId>`
  // when the card exists only from flow telemetry
  workflowRunId: string;
  // every gh run id merged into the card — a flow rerun of the same tag mints
  // a NEW run id, all of them are one card (one deploy story per tag)
  runIds: string[];
  projectId: string;
  namespace: string;
  commitMessage: string | null;
  tag: string;
  // serf workflow file the master ran, e.g. owner/serf/.github/workflows/deploy_v2.yml@refs/heads/master
  workflowRef: string | null;
  workflowFile: string;
  apiVersion: string;
  // direct link to the serf master workflow run (…/actions/runs/<id>), sent since api v3
  runUrl: string | null;
  startDate: string;
  endDate: string;
  hasError: boolean;
  // gh-action rerun (flow /retrigger → actions.reRunWorkflow, same run id)
  retriggered: boolean;
  retriggeredAt: string | null;
  // flow rerun (flow /trigger-latest → fresh flow execution + fresh serf dispatch)
  flowRetriggered: boolean;
  flowRetriggeredAt: string | null;
  stages: Partial<Record<DeployStage, DeployEventDto>>;
  events: DeployEventDto[];
  // flattened master attempts across all flow attempts (mini envelope / back-compat)
  attempts: DeployAttemptDto[];
  // level-1 timeline: one entry per flow execution for the tag
  flowAttempts: DeployFlowAttemptDto[];
  // true when the run exists only from flow (webhook) telemetry: the GitHub Action
  // never started, so there is no real workflowRunId and nothing to retrigger
  flowOnly: boolean;
}

export interface GetDeployRunsQuery {
  projectId?: string;
  workflowRunId?: string;
  dateRange?: { startDate?: string; endDate?: string };
  limit?: number;
}

// steps arrive as a JSON array string ('["start","checkout"]') from the workflows
export function parseSteps(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw === '') return [];
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

const FLOW_STAGES = ['FLOW_START', 'FLOW_END', 'FLOW_ERROR'] as const;
// run-level markers (NOT workflow stages): posted by flow's rerun APIs so stat
// can badge the card. RETRIGGER carries the re-run's workflowRunId; FLOW_RETRIGGER
// arrives with no run id (the fresh serf run doesn't exist yet) and is attached
// to the card by its tag
const MARKER_STAGES = ['RETRIGGER', 'FLOW_RETRIGGER'] as const;
// runtime boots carry the tag in eventData, so they attach by tag even without a run id
const NULL_ID_VISIBLE_STAGES = [...FLOW_STAGES, 'FLOW_RETRIGGER', 'RUNTIME_START'] as const;
// runtime re-boots (hosting sleep-wake) must never move a card's activity dates
const isRuntimeStage = (e: DeployEventDto): boolean => e.stage === 'RUNTIME_START';

// the tag of an event, wherever it hides:
// - master/slave events: eventData IS the plain tag string (serf convention)
// - flow events + FLOW_RETRIGGER marker: eventData is JSON, tag in .tag
// - RETRIGGER marker: JSON, tag recoverable from runName ("Deploy <p>@<ns> | v<tag>")
export function eventDataTag(event: DeployEventDto): string {
  if (event.stage === 'RETRIGGER') {
    try {
      const parsed = JSON.parse(event.eventData) as { runName?: unknown };
      const name = parsed.runName == null ? '' : String(parsed.runName);
      const at = name.lastIndexOf('| v');
      return at >= 0 ? name.slice(at + 3) : '';
    } catch {
      return '';
    }
  }
  if (event.stage.startsWith('FLOW_')) {
    try {
      const parsed = JSON.parse(event.eventData) as { tag?: unknown };
      return parsed.tag == null ? '' : String(parsed.tag);
    } catch {
      return event.eventData;
    }
  }
  return event.eventData;
}

const isMarker = (e: DeployEventDto): boolean => (MARKER_STAGES as readonly string[]).includes(e.stage);

// intermediate card under construction, keyed by `${projectId}\t${namespace}\t${tag}`
// (tag '' → legacy pre-tag events: one card per workflowRunId, old behavior)
interface CardBuild {
  projectId: string;
  namespace: string;
  tag: string;
  events: DeployEventDto[]; // chronological (sorted by id at assembly)
  realRunIds: string[]; // gh run ids merged in, chronological
}

// split a card's chronological events into flow attempts (level 1), each
// holding its master attempts (level 2, split on repeated MASTER_START):
// - a FLOW_START opens a new flow attempt only when the current one already
//   ended (FLOW_END/FLOW_ERROR) — two STARTs with no terminal event between
//   are the same execution re-announced (noy fire-and-forget replays)
// - an orphan FLOW_ERROR (START lost while stat was cold) opens one alone
// - master/slave events without any open flow attempt (retrigger-only cards,
//   legacy data) land in one implicit flow attempt
export function buildFlowAttempts(events: DeployEventDto[]): DeployFlowAttemptDto[] {
  const flowAttempts: DeployFlowAttemptDto[] = [];
  let flow: DeployFlowAttemptDto | null = null;
  let master: DeployAttemptDto | null = null;
  const openFlow = (e: DeployEventDto) => {
    flow = { startDate: e.eventDate, endDate: e.eventDate, hasError: false, stages: {}, events: [], attempts: [] };
    flowAttempts.push(flow);
    master = null;
  };
  const ended = (f: DeployFlowAttemptDto | null): boolean =>
    !!f && (!!(f.stages.FLOW_END || f.stages.FLOW_ERROR));
  const openMaster = (e: DeployEventDto) => {
    if (!flow) openFlow(e);
    const f = flow!;
    if (f.attempts.length === 0 || (e.stage === 'MASTER_START' && f.attempts[f.attempts.length - 1].stages.MASTER_START)) {
      master = { startDate: e.eventDate, endDate: e.eventDate, hasError: false, stages: {}, events: [] };
      f.attempts.push(master);
    }
  };

  for (const e of events) {
    if (isMarker(e)) {
      // markers are card-level metadata; keep them in the open flow attempt's
      // events (if any) for the raw log, but they never split or stage
      const open = flow as DeployFlowAttemptDto | null;
      if (open) {
        open.events.push(e);
        open.endDate = e.eventDate;
      }
      continue;
    }
    if (e.stage === 'FLOW_START') {
      if (!flow || ended(flow)) openFlow(e);
    } else if (e.stage === 'FLOW_ERROR') {
      if (!flow) openFlow(e);
    } else if (e.stage === 'FLOW_END') {
      if (!flow) openFlow(e);
    } else {
      openMaster(e);
    }
    const f = flow!;
    // flowAttempt.stages holds ONLY FLOW_* stages — MASTER_*/SLAVE_* belong
    // strictly to each master attempt so attempt 1's SLAVE_START/END never leak
    // into attempt 2 when attempt 2 has no slave events
    if ((FLOW_STAGES as readonly string[]).includes(e.stage)) {
      const stage = e.stage as DeployStage;
      if (!f.stages[stage]) f.stages[stage] = e; // first occurrence of the stage in THIS flow execution
    }
    f.events.push(e);
    // RUNTIME_START lands in events/stages but never moves activity dates — a
    // sleep-wake re-boot is not deploy activity and must not re-sort the card
    if (!isRuntimeStage(e)) f.endDate = e.eventDate;
    if (master && e.stage !== 'FLOW_START' && e.stage !== 'FLOW_END' && e.stage !== 'FLOW_ERROR') {
      const m = master as DeployAttemptDto;
      if ((DEPLOY_STAGES as readonly string[]).includes(e.stage)) {
        const stage = e.stage as DeployStage;
        if (!m.stages[stage]) m.stages[stage] = e;
      }
      m.events.push(e);
      m.hasError = m.hasError || e.isError === 1;
      if (!isRuntimeStage(e)) m.endDate = e.eventDate;
    }
  }
  for (const f of flowAttempts) {
    // flow execution's error status = latest master attempt when any ran (a
    // successful serf rerun clears an earlier failed attempt), else flow-level
    f.hasError = f.attempts.length > 0
      ? f.attempts[f.attempts.length - 1].hasError
      : !!f.stages.FLOW_ERROR && !f.stages.FLOW_END;
    // a recovered deferral (FLOW_ERROR + FLOW_END in the SAME flow execution,
    // any event order — the defer-to-noy notice can land after the resume's
    // END) must not stay staged: every status derivation reads
    // stages.FLOW_ERROR directly. The raw event stays in f.events for the log.
    if (f.stages.FLOW_ERROR && f.stages.FLOW_END) delete f.stages.FLOW_ERROR;
  }
  return flowAttempts;
}

// fetch deploy events and group them into run cards — one card per
// (projectId, namespace, tag), newest first — the query logic shared by
// POST /get-deploy-runs and the mini envelope
export async function fetchDeployRuns(pool: Pool, query: GetDeployRunsQuery = {}): Promise<DeployRunDto[]> {
  const { projectId, workflowRunId, dateRange, limit } = query;

  const conditions: string[] = [`(workflowRunId IS NOT NULL OR stage IN (${NULL_ID_VISIBLE_STAGES.map((s) => `'${s}'`).join(',')}))`];
  const queryParams: (string | number)[] = [];
  if (projectId) {
    conditions.push('projectId = ?');
    queryParams.push(projectId);
  }
  if (workflowRunId) {
    conditions.push('workflowRunId = ?');
    queryParams.push(workflowRunId);
  }
  if (dateRange?.startDate) {
    conditions.push('eventDate >= ?');
    queryParams.push(dateRange.startDate);
  }
  if (dateRange?.endDate) {
    conditions.push('eventDate <= ?');
    queryParams.push(dateRange.endDate);
  }
  // a run has up to ~6 events per attempt; fetch a window, group, then trim to the run limit
  queryParams.push(Math.max((limit || 50) * 8, 100));
  const sql = `SELECT id, projectId, namespace, stage, isError, eventData, eventDate, workflow, workflowRunId, commitMessage, steps, workflowRef, apiVersion, runUrl, error
    FROM events WHERE ${conditions.join(' AND ')} ORDER BY id DESC LIMIT ?`;

  const [rows] = await pool.query(sql, queryParams);
  const dbRows = rows as (EventRow & {
    workflow: string | null;
    workflowRunId: string | null;
    commitMessage: string | null;
    steps: string | null;
    workflowRef: string | null;
    apiVersion: string | null;
    runUrl: string | null;
    error: string | null;
  })[];

  const toDto = (row: (typeof dbRows)[number]): DeployEventDto => ({
    id: row.id,
    projectId: row.projectId,
    namespace: row.namespace,
    stage: row.stage,
    workflow: row.workflow,
    isError: row.isError,
    eventData: row.eventData,
    eventDate: row.eventDate,
    steps: parseSteps(row.steps),
    commitMessage: row.commitMessage,
    workflowRef: row.workflowRef,
    apiVersion: row.apiVersion,
    runUrl: row.runUrl ?? null,
    error: row.error ?? null,
  });

  // pass 1 (chronological): real events bucket per gh run id; loose events
  // (flow telemetry + markers, no run id) kept aside for tag-based attachment
  const byRun = new Map<string, DeployEventDto[]>();
  const loose: DeployEventDto[] = [];
  for (const row of [...dbRows].reverse()) {
    const dto = toDto(row);
    if (row.workflowRunId) {
      const list = byRun.get(row.workflowRunId) || [];
      list.push(dto);
      byRun.set(row.workflowRunId, list);
    } else {
      loose.push(dto);
    }
  }

  // pass 2: cards keyed by (project, namespace, tag). A real run's tag comes
  // from its master/slave events (plain-string eventData); pre-tag legacy
  // events (tag '') fall back to one card per run id — the old grouping.
  const cards = new Map<string, CardBuild>();
  const cardKey = (projectId: string, namespace: string, tag: string, runId = '') =>
    `${projectId}\t${namespace}\t${tag || `run:${runId}`}`;
  const firstRealId = new Map<string, number>(); // runId → its own first event id (positional fallback)
  const runIdToCardKey = new Map<string, string>(); // runId → the card it landed in
  for (const [runId, events] of byRun) {
    firstRealId.set(runId, events[0].id);
    const tag = events.map(eventDataTag).find((v) => v) || '';
    const key = cardKey(events[0].projectId, events[0].namespace, tag, runId);
    runIdToCardKey.set(runId, key);
    const card = cards.get(key) || {
      projectId: events[0].projectId,
      namespace: events[0].namespace,
      tag,
      events: [],
      realRunIds: [],
    };
    card.events.push(...events);
    card.realRunIds.push(runId);
    cards.set(key, card);
  }

  // pass 3: attach loose events by their tag — the SAME tag lands on the SAME
  // card as its master events, so a defer-resume flow pair can never hop onto
  // a newer tag's card (the v0.0.19/v0.0.21 mislabel). Tagless loose events
  // (unparsable eventData) keep the old positional fallback: the earliest
  // subsequent real run of the same project+namespace, else a provisional card.
  const unplaced: DeployEventDto[] = [];
  for (const e of loose) {
    const tag = eventDataTag(e);
    if (tag) {
      const key = cardKey(e.projectId, e.namespace, tag);
      const card = cards.get(key) || {
        projectId: e.projectId,
        namespace: e.namespace,
        tag,
        events: [],
        realRunIds: [],
      };
      card.events.push(e);
      cards.set(key, card);
    } else {
      unplaced.push(e);
    }
  }
  for (const e of unplaced) {
    const target = [...firstRealId.entries()]
      .filter(([runId, firstId]) => {
        const events = byRun.get(runId)!;
        return events[0].projectId === e.projectId && events[0].namespace === e.namespace && firstId > e.id;
      })
      .sort((a, b) => (a[1] < b[1] ? -1 : 1))[0]?.[0];
    // join the target run's card wherever it keyed (by tag, or run-id for legacy)
    const key = target
      ? runIdToCardKey.get(target)!
      : cardKey(e.projectId, e.namespace, '', `flow:${e.id}`);
    const card = cards.get(key) || {
      projectId: e.projectId,
      namespace: e.namespace,
      tag: '',
      events: [],
      realRunIds: [],
    };
    card.events.push(e);
    cards.set(key, card);
  }

  return [...cards.values()]
    .map((card) => {
      const events = [...card.events].sort((a, b) => (a.id < b.id ? -1 : 1));
      const flowAttempts = buildFlowAttempts(events);
      // card state = the LATEST flow execution's latest master attempt; endDate
      // keeps the last activity for the ordering
      const latestFlow = flowAttempts[flowAttempts.length - 1];
      const latest = latestFlow.attempts[latestFlow.attempts.length - 1] ?? null;
      const stages: DeployRunDto['stages'] = { ...latestFlow.stages, ...(latest?.stages ?? {}) };
      // real identity: the chronologically-last gh run id merged into the card
      const lastRunIdx = card.realRunIds.length
        ? card.realRunIds.reduce((best, runId, i) => (
            (byRun.get(runId)?.[byRun.get(runId)!.length - 1]?.id ?? 0)
            > (byRun.get(card.realRunIds[best])?.[byRun.get(card.realRunIds[best])!.length - 1]?.id ?? 0) ? i : best), 0)
        : -1;
      const workflowRunId = lastRunIdx >= 0 ? card.realRunIds[lastRunIdx] : `flow:${events[0].id}`;
      // markers + structural inference: explicit RETRIGGER / FLOW_RETRIGGER
      // markers badge a rerun immediately on click (before the rerun starts);
      // structural inference (2+ master attempts on one run id = action rerun,
      // 2+ distinct gh run ids on one tag = flow rerun — defer-resume has only
      // 1 run id) keeps badges intact even if a marker was dropped in transit
      const retriggerEvts = events.filter((e) => e.stage === 'RETRIGGER');
      const extraMasterAttempts = flowAttempts.flatMap((f) => f.attempts.slice(1));
      const retriggered = retriggerEvts.length > 0 || extraMasterAttempts.length > 0;
      const retriggeredAt = retriggerEvts.length
        ? retriggerEvts[retriggerEvts.length - 1].eventDate
        : (extraMasterAttempts.length ? extraMasterAttempts[extraMasterAttempts.length - 1].startDate : null);
      const flowRetriggerEvts = events.filter((e) => e.stage === 'FLOW_RETRIGGER');
      const flowRetriggered = flowRetriggerEvts.length > 0 || card.realRunIds.length > 1;
      const flowRetriggeredAt = flowRetriggerEvts.length
        ? flowRetriggerEvts[flowRetriggerEvts.length - 1].eventDate
        : (card.realRunIds.length > 1 ? latestFlow.startDate : null);
      // run-level fields reflect the latest master attempt of the latest flow
      // execution (the CURRENT deploy state), not the first event — the tag of
      // a card is what its master events say it is
      const latestEvents = latest?.events ?? latestFlow.events;
      const commitMessage =
        latestEvents.map((e) => e.commitMessage).filter(Boolean).slice(-1)[0]
        ?? events.map((e) => e.commitMessage).find((v) => v) ?? null;
      // workflow file + api version come from the master events only
      const workflowRef = latestEvents.map((e) => e.workflowRef).find((v) => v) || null;
      // file name without the @ref suffix: …/.github/workflows/deploy_v2.yml@refs/heads/master
      const workflowFile = workflowRef ? workflowRef.split('@')[0].split('/').pop() as string : '';
      // events predating the field were sent by deploy.yml = api v1
      const apiVersion = latestEvents.map((e) => e.apiVersion).find((v) => v) || '1';
      const runUrl = latestEvents.map((e) => e.runUrl).find((v) => v) || null;
      const attempts = flowAttempts.flatMap((f) => f.attempts);
      return {
        workflowRunId,
        runIds: [...card.realRunIds],
        projectId: card.projectId,
        namespace: card.namespace,
        commitMessage,
        tag: card.tag || events.map(eventDataTag).find((v) => v) || '',
        workflowRef,
        workflowFile,
        apiVersion,
        runUrl,
        startDate: latestFlow.startDate,
        // last NON-runtime activity (see buildFlowAttempts): the runtime row
        // carries its own time, sleep-wake re-boots must not float old cards to the top
        endDate: ([...events].reverse().find((e) => !isRuntimeStage(e)) ?? events[events.length - 1]).eventDate,
        hasError: latestFlow.hasError,
        retriggered,
        retriggeredAt,
        flowRetriggered,
        flowRetriggeredAt,
        stages,
        events,
        attempts,
        flowAttempts,
        flowOnly: card.realRunIds.length === 0,
      };
    })
    // sort by last activity (endDate), not startDate — a rerun adds events to
    // the card, its rerun events make it the most recent activity, so it must
    // surface as the latest run
    .sort((a, b) => (a.endDate < b.endDate ? 1 : -1))
    .slice(0, limit || 50);
}
