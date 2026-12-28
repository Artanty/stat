import { Space, Tag, Typography } from 'antd';
import React from 'react';
import { DeployEvent, DeployRun, DeployStage } from './api.service';

const { Text } = Typography;

export type RunStatus = 'error' | 'running' | 'master-done' | 'done' | 'live';

// antd Badge takes either a status (error/processing/default) or a preset color —
// purple/blue dots have no status equivalent, so the meta carries one of the two
export interface BadgeSpec {
  status?: 'error' | 'processing' | 'default';
  color?: string;
}

export interface StatusMeta {
  badge: BadgeSpec;
  label: string;
}

// phase color-code: flow = gold, master serf action = purple, slave gh-action =
// blue (the same presets as the 'flow retriggered' / 'action retriggered' tags);
// GREEN only at the very end — the 'runtime started' confirmation (feat stat-event)
export const STATUS_META: Record<RunStatus, StatusMeta> = {
  error: { badge: { status: 'error' }, label: 'error' },
  running: { badge: { status: 'processing' }, label: 'running' },
  // master finished without slave events = the run ended at the master phase
  'master-done': { badge: { color: 'purple' }, label: 'master done' },
  done: { badge: { color: 'blue' }, label: 'done' },
  // backend booted after the deploy (RUNTIME_START) = deploy confirmed live
  live: { badge: { color: 'green' }, label: 'live' },
};

export const runStatus = (run: DeployRun): RunStatus => {
  // a recovered deferral (defer-to-noy notice + later successful dispatch)
  // shows FLOW_END — only an UNRECOVERED flow error is a real error
  if ((run.stages.FLOW_ERROR && !run.stages.FLOW_END) || run.stages.MASTER_ERROR || run.stages.SLAVE_ERROR) return 'error';
  if (run.stages.RUNTIME_START) return 'live';
  if (run.stages.SLAVE_END) return 'done';
  if (run.stages.MASTER_END) return 'master-done';
  return 'running';
};

export const fmtDate = (s: string) => new Date(s).toLocaleString();
export const fmtTime = (s: string) => new Date(s).toLocaleTimeString();
// date shown once from start, then bare times — a second full date is redundant even across midnight
export const fmtRange = (start: string, end: string) => `${fmtDate(start)} → ${fmtTime(end)}`;

export const MASTER_CHIPS = ['start', 'checkout', 'tech-stack', 'safe', 'env-created', 'push'];
// flow (webhook service) step tags, in the order flow passes them (src/runContext wiring)
export const FLOW_CHIPS = ['webhook-received', 'signature-verified', 'tag-parsed', 'prev-tag-resolved', 'namespaces-resolved', 'safe-version', 'dispatch'];
export const BRANCH_CHIPS = ['vercel-json', 'render-yaml', 'ftp-workflow', 'vh-workflow', 'vds-workflow'];
export const SLAVE_WORKFLOW_MARKS = ['ftp-workflow', 'vh-workflow', 'vds-workflow'];
// timeline dot/chip colors per pipeline phase — gold flow, purple master serf
// action, blue slave gh-action; green is reserved for the terminal 'runtime
// started' row only (see STATUS_META)
export const PHASE_COLORS = { flow: 'gold', master: 'purple', slave: 'blue' } as const;
export const HOSTING_BY_BRANCH: Record<string, { name: string; color: string }> = {
  'vercel-json': { name: 'vercel', color: 'default' },
  'render-yaml': { name: 'render', color: 'blue' },
  'ftp-workflow': { name: 'ftp', color: 'orange' },
  'vh-workflow': { name: 'timeweb vh', color: 'green' },
  'vds-workflow': { name: 'vds', color: 'purple' },
};

export interface TimelineItem {
  key: string;
  color: string;
  label?: React.ReactNode;
  children: React.ReactNode;
}

// full chip row: every possible step, lit in the row's phase color if taken in this run
export const schemaChips = (
  steps: string[],
  chips: string[],
  lit: (c: string) => boolean,
  litColor: string = PHASE_COLORS.slave
) => (
  <Space size={[4, 4]} wrap>
    {chips.map((c) => (
      <Tag key={c} color={lit(c) ? litColor : 'default'} style={{ opacity: lit(c) ? 1 : 0.55 }}>
        {c}
      </Tag>
    ))}
  </Space>
);

// master action lives in the serf repo — link to the workflow file that ran.
// workflowRef = owner/repo/.github/workflows/<file>@<ref> (sent by the master since api v2;
// older events carry none = deploy.yml, api v1).
export const SERF_ACTIONS_URL = 'https://github.com/Artanty/serf/actions';
export const serfWorkflow = (ev?: DeployEvent): { url: string; label: string } => {
  const api = ev?.apiVersion || '1';
  const ref = ev?.workflowRef || '';
  const [path] = ref.split('@');
  const file = path.split('/').pop() || 'deploy.yml';
  const url = ref
    ? `https://github.com/${path.slice(0, -file.length - 1)}/actions/workflows/${file}`
    : SERF_ACTIONS_URL;
  return { url, label: `api v${api} · ${file}` };
};

// stages of ONE attempt (not the whole merged run) — pass run.stages or attempt.stages.
// actions: optional host-rendered buttons docked under the 'flow — webhook' and
// 'master start' steps (the rerun-flow / rerun-serf FeatureSlots) — the timeline
// only places them, it stays feature-agnostic
export const buildTimelineItems = (
  stages: Partial<Record<DeployStage, DeployEvent>>,
  masterSteps: string[],
  slaveSteps: string[],
  borderColor: string,
  actions?: { flowStart?: React.ReactNode; masterStart?: React.ReactNode }
): TimelineItem[] => {
  const items: TimelineItem[] = [];
  const push = (key: string, color: string, title: string, time?: string, extra?: React.ReactNode) => {
    items.push({
      key,
      color,
      label: time ? (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {fmtTime(time)}
        </Text>
      ) : undefined,
      children: (
        <Space direction="vertical" size={2}>
          <Text strong={color === 'red'} style={color === 'red' ? { color: '#ff4d4f' } : undefined}>
            {title}
          </Text>
          {extra}
        </Space>
      ),
    });
  };

  const slaveWorkflowGenerated = SLAVE_WORKFLOW_MARKS.some((m) => masterSteps.includes(m));

  // the very end — green ONLY in its row: the backend booted after the deploy
  // (feat stat-event posts RUNTIME_START from the runtime's init phase, matched
  // to this run by its serf-injected identity envs). Web deploys get the same
  // row from feat deploy-verify with runUrl = the verified prod URL — the link
  // is rendered whenever the event carries one (backends' boots don't).
  // A card can hold ONLY RUNTIME_START events (the tag's flow/master telemetry
  // was lost, sleep-wake re-boots keep the card alive) — the row must render
  // on the early-return paths too, or such a run shows an EMPTY timeline.
  const pushRuntimeStart = () => {
    if (!stages.RUNTIME_START) return;
    const verifyFailed = !!stages.RUNTIME_START.isError;
    push('runtime-start', verifyFailed ? 'red' : 'green', 'runtime started', stages.RUNTIME_START.eventDate, (
      <Space direction="vertical" size={2}>
        <Text type={verifyFailed ? 'danger' : 'secondary'}>
          {verifyFailed ? 'verify failed — deploy not confirmed live' : 'backend booted — deploy live'}
        </Text>
        {verifyFailed && stages.RUNTIME_START.error && (
          <Text type="danger" code style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {stages.RUNTIME_START.error}
          </Text>
        )}
        {stages.RUNTIME_START.runUrl && (
          <a href={stages.RUNTIME_START.runUrl} target="_blank" rel="noreferrer">
            web live ↗
          </a>
        )}
      </Space>
    ));
  };


  // flow (webhook service) — FIRST in the timeline, like the master action step.
  // Present from FLOW_START (before the GitHub Action exists) on; steps from the
  // freshest terminal event, falling back to START's prelude while running.
  // FLOW_ERROR alone also renders: a deferred dispatch whose START got lost
  // (stat was cold) is still a flow execution worth showing
  if (stages.FLOW_START || stages.FLOW_ERROR) {
    const flowSteps = stages.FLOW_END?.steps ?? stages.FLOW_ERROR?.steps ?? stages.FLOW_START?.steps ?? [];
    push('flow-start', PHASE_COLORS.flow, 'flow — webhook', stages.FLOW_START?.eventDate ?? stages.FLOW_ERROR?.eventDate, (
      <Space direction="vertical" size={2}>
        <Text type="secondary">github webhook → serf dispatch</Text>
        {actions?.flowStart}
      </Space>
    ));
    items.push({
      key: 'flow-steps',
      color: 'gray',
      children: schemaChips(flowSteps, FLOW_CHIPS, (c) => flowSteps.includes(c), PHASE_COLORS.flow),
    });
    if (stages.FLOW_END) {
      push('flow-end', PHASE_COLORS.flow, 'flow end — dispatched', stages.FLOW_END.eventDate);
    } else if (stages.FLOW_ERROR) {
      push('flow-error', 'red', 'flow error', stages.FLOW_ERROR.eventDate, (
        <Text type="secondary">last passed step: {flowSteps[flowSteps.length - 1] || '—'}</Text>
      ));
    } else {
      items.push({ key: 'flow-open', color: 'gray', children: <Text type="secondary">flow running…</Text> });
    }
    // flow-only run: the serf action never started (dispatch failed / never reached)
    if (!stages.MASTER_START) {
      items.push({
        key: 'no-master',
        color: stages.FLOW_ERROR ? 'red' : 'gray',
        children: <Text type="secondary">github action not started</Text>,
      });
      pushRuntimeStart();
      return items;
    }
  }

  // master action lives in the serf repo — link straight to its workflow file.
  // Rendered only when master events exist: a flow-only attempt (deferred
  // dispatch, action never started) must not show a phantom master step.
  // RUNTIME_START-only cards (flow/master telemetry lost, only backend boots
  // recorded) must not show an EMPTY timeline — explain + the boot row
  if (!stages.MASTER_START) {
    // runtime-only card (flow/master telemetry lost, only backend boots
    // recorded): explain WHY no flow/master steps, then the boot row
    if (!stages.FLOW_START && !stages.FLOW_ERROR && items.length === 0) {
      items.push({
        key: 'no-telemetry',
        color: 'gray',
        children: <Text type="secondary">no flow/master telemetry recorded for this run</Text>,
      });
    }
    pushRuntimeStart();
    return items;
  }
  const serf = serfWorkflow(stages.MASTER_START);
  // 'api vN · <file> ↗ | all ↗ | run ↗' — file link, the repo's full actions
  // list, and the exact master run (runUrl sent by serf since api v3; missing
  // on older events — the link row simply drops it)
  const masterLinks = (
    <Space direction="vertical" size={2}>
      <Space size={6} wrap>
        <a href={serf.url} target="_blank" rel="noreferrer">
          {serf.label} ↗
        </a>
        <a href={SERF_ACTIONS_URL} target="_blank" rel="noreferrer">
          all ↗
        </a>
        {stages.MASTER_START?.runUrl && (
          <a href={stages.MASTER_START.runUrl} target="_blank" rel="noreferrer">
            run ↗
          </a>
        )}
      </Space>
      {actions?.masterStart}
    </Space>
  );
  push('master-start', PHASE_COLORS.master, 'master start', stages.MASTER_START?.eventDate, masterLinks);
  items.push({
    key: 'master-steps',
    color: 'gray',
    children: (
      <Space direction="vertical" size={4} style={{ marginTop: 2 }}>
        {schemaChips(masterSteps, MASTER_CHIPS.filter((c) => c !== 'push'), (c) => masterSteps.includes(c), PHASE_COLORS.master)}
        <div style={{ borderTop: `1px dashed ${borderColor}`, width: 'fit-content', minWidth: 180 }} />
        {schemaChips(masterSteps, BRANCH_CHIPS, (c) => masterSteps.includes(c), PHASE_COLORS.master)}
        <Space size={[4, 4]} wrap>
          <Tag color={stages.MASTER_END ? PHASE_COLORS.master : 'default'} style={{ opacity: stages.MASTER_END ? 1 : 0.55 }}>
            push
          </Tag>
        </Space>
      </Space>
    ),
  });
  if (stages.MASTER_END) {
    push('master-end', PHASE_COLORS.master, 'master end — pushed to slave repo', stages.MASTER_END.eventDate);
  } else if (stages.MASTER_ERROR) {
    // what failed: the error text the workflow sent (error column, api v3) + a direct
    // link to the failed run; falls back to the legacy bare row for old events
    const errText = stages.MASTER_ERROR.error
      ?? 'see the run log for details';
    push('master-error', 'red', 'master error', stages.MASTER_ERROR.eventDate, (
      <Space direction="vertical" size={2} style={{ maxWidth: 460 }}>
        <Text type="secondary">last passed step: {masterSteps[masterSteps.length - 1] || '—'}</Text>
        <Text type="danger" code style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {errText}
        </Text>
        {stages.MASTER_ERROR.runUrl && (
          <a href={stages.MASTER_ERROR.runUrl} target="_blank" rel="noreferrer">
            failed run ↗
          </a>
        )}
      </Space>
    ));
  } else {
    items.push({ key: 'master-open', color: 'gray', children: <Text type="secondary">master running…</Text> });
  }

  if (stages.SLAVE_START || stages.SLAVE_END || stages.SLAVE_ERROR) {
    push('slave-start', PHASE_COLORS.slave, 'slave start', stages.SLAVE_START?.eventDate);
    items.push({
      key: 'slave-steps',
      color: 'gray',
      children: schemaChips(
        slaveSteps,
        ['checkout', ...(slaveSteps.length ? slaveSteps : ['build', 'deploy']).filter((c) => c !== 'checkout')],
        (c) => slaveSteps.includes(c),
        PHASE_COLORS.slave
      ),
    });
    if (stages.SLAVE_END) {
      push('slave-end', PHASE_COLORS.slave, 'slave end — deployed', stages.SLAVE_END.eventDate);
    } else if (stages.SLAVE_ERROR) {
      push('slave-error', 'red', 'slave error', stages.SLAVE_ERROR.eventDate, (
        <Text type="secondary">last passed step: {slaveSteps[slaveSteps.length - 1] || '—'}</Text>
      ));
    } else {
      items.push({ key: 'slave-open', color: 'gray', children: <Text type="secondary">slave running…</Text> });
    }
  } else if (stages.MASTER_END) {
    items.push({
      key: 'no-slave',
      color: 'gray',
      children: <Text type="secondary">no slave workflow — platform deploys on push</Text>,
    });
  }

  const hosting = HOSTING_BY_BRANCH[BRANCH_CHIPS.find((c) => masterSteps.includes(c)) ?? ''];
  const live = !!stages.SLAVE_END || (!!stages.MASTER_END && !slaveWorkflowGenerated);
  const failed = !!stages.MASTER_ERROR || !!stages.SLAVE_ERROR;
  if (hosting) {
    // the hosting dot ends in the color of the phase that reached it — slave
    // (workflow branch) blue, master (platform deploys on push) purple; green
    // is NOT used here, it belongs to the terminal 'runtime started' row only
    items.push({
      key: 'hosting',
      color: failed ? 'red' : live ? (slaveWorkflowGenerated ? PHASE_COLORS.slave : PHASE_COLORS.master) : 'gray',
      children: (
        <Space size={6}>
          <Text type="secondary">hosting:</Text>
          <Tag
            color={failed ? 'error' : live ? hosting.color : 'default'}
            style={{ marginInlineEnd: 0, opacity: live || failed ? 1 : 0.55 }}
          >
            {hosting.name}
          </Tag>
        </Space>
      ),
    });
  }
  // the very end — green ONLY here: the backend booted after the deploy (feat
  // stat-event posts RUNTIME_START from the runtime's init phase, matched to
  // this run by its serf-injected identity envs). Web deploys get the same row
  // from feat deploy-verify with runUrl = the verified prod URL — the link is
  // rendered whenever the event carries one (backends' boots don't)
  pushRuntimeStart();
  return items;
};
