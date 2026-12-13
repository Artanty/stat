import { Badge, Button, Col, Empty, Input, List, Row, Select, Space, Tag, Timeline, Tooltip, Typography } from 'antd';
import { EyeInvisibleOutlined, EyeOutlined, LeftOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import React, { useEffect, useMemo, useState } from 'react';
import { FeatureSlot } from '../FeatureSlot';
import { DeployRun, getDeployRuns } from '../api.service';
import { connectTikLive } from '../tikLive';
import { useTheme } from '../theme';
import {
  BRANCH_CHIPS,
  SLAVE_WORKFLOW_MARKS,
  STATUS_META,
  buildTimelineItems,
  fmtRange,
  fmtDate,
  runStatus,
  type BadgeSpec,
} from '../deployTimeline';

const { Text, Title } = Typography;

interface ProjectRowProps {
  title: string;
  count: number;
  namespaces?: string[];
  badge: BadgeSpec;
  selected: boolean;
  dimmed?: boolean;
  onSelect: () => void;
  onHide?: () => void;
  onUnhide?: () => void;
}

const ProjectRow: React.FC<ProjectRowProps> = ({ title, count, namespaces, badge, selected, dimmed, onSelect, onHide, onUnhide }) => {
  const { colors } = useTheme();
  return (
    <div
      onClick={onSelect}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '5px 8px',
        marginBottom: 4,
        borderRadius: 6,
        cursor: 'pointer',
        border: `1px solid ${selected ? '#1677ff' : colors.border}`,
        background: colors.surface,
        opacity: dimmed ? 0.55 : 1,
      }}
    >
      <Badge {...badge} />
      <Text strong={selected} ellipsis style={{ flexShrink: 1, minWidth: 0 }}>{title}</Text>
      <Space size={2} wrap style={{ flexShrink: 0 }}>
        {(namespaces ?? []).map((ns) => (
          <Tag key={ns} style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', padding: '0 4px' }}>{ns}</Tag>
        ))}
      </Space>
      <Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto' }}>{count}</Text>
      {onHide && (
        <EyeInvisibleOutlined
          onClick={(e) => { e.stopPropagation(); onHide(); }}
          style={{ color: colors.muted }}
        />
      )}
      {onUnhide && (
        <EyeOutlined
          onClick={(e) => { e.stopPropagation(); onUnhide(); }}
          style={{ color: colors.muted }}
        />
      )}
    </div>
  );
};

export const DeployTab: React.FC = () => {
  const { colors } = useTheme();
  const [runs, setRuns] = useState<DeployRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [project, setProject] = useState<string>(() => localStorage.getItem('deployTabProject') || 'all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [namespace, setNamespace] = useState<string>(
    () => localStorage.getItem('deployTabNamespace') || 'all'
  );
  const [showHidden, setShowHidden] = useState(false);
  // auto-reload interval for the runs list: '-' = off, otherwise seconds between reloads
  const [autoReload, setAutoReload] = useState<string>(
    () => localStorage.getItem('deployTabAutoReload') || '-'
  );
  const [hidden, setHidden] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('deployTabHiddenProjects') || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  });

  const persistHidden = (next: string[]) => {
    setHidden(next);
    localStorage.setItem('deployTabHiddenProjects', JSON.stringify(next));
  };

  const hideProject = (projectId: string) => {
    persistHidden(Array.from(new Set([...hidden, projectId])));
    if (project === projectId) setProject('all');
  };

  const unhideProject = (projectId: string) => {
    persistHidden(hidden.filter((p) => p !== projectId));
  };

  const loadRuns = async () => {
    setLoading(true);
    try {
      const data = await getDeployRuns({ limit: 50 });
      setRuns(data);
    } catch (e: any) {
      console.log(e.message);
      setRuns([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    localStorage.setItem('deployTabProject', project);
    loadRuns();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // live updates: tik state-hash listener — onChange fires when any /add-event bumped
  // the hash (feat `callback` chain); silent no-op without TIK_URL/TIK_TOKEN envs
  useEffect(() => connectTikLive({ onChange: () => { loadRuns(); } }), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps

  // periodic reload when a non-'-' interval is selected
  useEffect(() => {
    if (autoReload === '-') return;
    const seconds = Number(autoReload);
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    const timer = setInterval(() => loadRuns(), seconds * 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoReload]);

  const changeAutoReload = (v: string) => {
    setAutoReload(v);
    localStorage.setItem('deployTabAutoReload', v);
  };

  // sorted by name, with run count, unique namespaces and last-run status, derived from the fetched runs
  const projects = useMemo(() => {
    const map = new Map<string, { count: number; namespaces: string[]; lastRun: DeployRun }>();
    for (const r of runs) {
      const cur = map.get(r.projectId);
      if (!cur) {
        map.set(r.projectId, { count: 1, namespaces: [r.namespace], lastRun: r });
      } else {
        cur.count += 1;
        if (!cur.namespaces.includes(r.namespace)) cur.namespaces.push(r.namespace);
        // last by ACTIVITY (endDate, same as the list order) — the badge and the
        // "rerun flow" gating must agree on what the project's last run is
        if (r.endDate > cur.lastRun.endDate) cur.lastRun = r;
      }
    }
    return Array.from(map.entries())
      .map(([projectId, v]) => ({ projectId, ...v }))
      .sort((a, b) => a.projectId.localeCompare(b.projectId));
  }, [runs]);

  const visibleProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter(
      (p) => (showHidden || !hidden.includes(p.projectId)) && (!q || p.projectId.toLowerCase().includes(q))
    );
  }, [projects, search, hidden, showHidden]);

  const namespaces = useMemo(
    () => Array.from(new Set(runs.map((r) => r.namespace))).sort(),
    [runs]
  );

  // filter helper: namespace applies everywhere runs are listed/counted
  const nsOk = (r: DeployRun) => namespace === 'all' || r.namespace === namespace;

  // runs of hidden projects stay out of 'all' regardless of the selected project
  const allVisibleCount = useMemo(
    () => runs.filter((r) => nsOk(r) && (showHidden || !hidden.includes(r.projectId))).length,
    [runs, namespace, hidden, showHidden]
  );

  const newestVisibleRun = useMemo(
    () => runs.find((r) => nsOk(r) && (showHidden || !hidden.includes(r.projectId))),
    [runs, namespace, hidden, showHidden]
  );

  const visibleRuns = useMemo(
    () => runs.filter(
      (r) => nsOk(r) && (project === 'all' || r.projectId === project) && (showHidden || !hidden.includes(r.projectId))
    ),
    [runs, namespace, project, hidden, showHidden]
  );

  // a persisted selection from an older session may not exist in the loaded runs — fall back
  useEffect(() => {
    if (project !== 'all' && runs.length > 0 && !runs.some((r) => r.projectId === project)) {
      setProject('all');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runs]);

  // keep the selected run inside the filtered list
  useEffect(() => {
    if (!visibleRuns.some((r) => r.workflowRunId === selectedId)) {
      setSelectedId(visibleRuns[0]?.workflowRunId ?? null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleRuns]);

  // a persisted namespace from an older session may not exist anymore — fall back
  useEffect(() => {
    if (runs.length > 0 && namespace !== 'all' && !namespaces.includes(namespace)) {
      setNamespace('all');
      localStorage.setItem('deployTabNamespace', 'all');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runs]);

  const changeNamespace = (v: string) => {
    setNamespace(v);
    localStorage.setItem('deployTabNamespace', v);
  };

  const run = useMemo(() => runs.find((r) => r.workflowRunId === selectedId) ?? null, [runs, selectedId]);

  // 2-level pagination: level 1 = flow executions (a flow rerun / defer-resume opens
  // a new one), level 2 = master attempts within the selected flow execution (an
  // action rerun re-runs the whole workflow under the same run id); null = follow the newest
  const [flowAttemptIdx, setFlowAttemptIdx] = useState<number | null>(null);
  const [attemptIdx, setAttemptIdx] = useState<number | null>(null);
  useEffect(() => {
    setFlowAttemptIdx(null);
    setAttemptIdx(null);
  }, [selectedId]);

  const flowAttemptList = useMemo(() => {
    if (!run) return [];
    return run.flowAttempts?.length
      ? run.flowAttempts
      : [{ startDate: run.startDate, endDate: run.endDate, hasError: run.hasError, stages: run.stages, events: run.events, attempts: run.attempts ?? [] }];
  }, [run]);
  const flowIdx = flowAttemptIdx === null || flowAttemptIdx >= flowAttemptList.length ? flowAttemptList.length - 1 : flowAttemptIdx;
  const flowAttempt = flowAttemptList[flowIdx];

  const attemptList = useMemo(() => {
    if (!flowAttempt) return [];
    return flowAttempt.attempts?.length
      ? flowAttempt.attempts
      : [{ startDate: flowAttempt.startDate, endDate: flowAttempt.endDate, hasError: flowAttempt.hasError, stages: flowAttempt.stages, events: flowAttempt.events }];
  }, [flowAttempt]);
  const idx = attemptIdx === null || attemptIdx >= attemptList.length ? attemptList.length - 1 : attemptIdx;
  const attempt = attemptList[idx];

  // "rerun flow" re-triggers the project's LATEST tag — only meaningful on the
  // project's last run card (on an older run it would silently rerun something else)
  const isLastRun = useMemo(
    () => !!run && run.workflowRunId === projects.find((p) => p.projectId === run.projectId)?.lastRun.workflowRunId,
    [run, projects]
  );

  const masterSteps = attempt?.stages.MASTER_END?.steps ?? attempt?.stages.MASTER_ERROR?.steps ?? [];
  const slaveSteps = attempt?.stages.SLAVE_END?.steps ?? attempt?.stages.SLAVE_ERROR?.steps ?? [];
  const slaveWorkflowGenerated = SLAVE_WORKFLOW_MARKS.some((m) => masterSteps.includes(m));

  // rerun buttons live AT the timeline step they redo (features stay behind
  // FeatureSlot; only URLs/attrs flow from here): "rerun flow" at the flow-webhook
  // step — gated to the project's last run; "rerun serf" at the master-start step —
  // it reRuns the gh-action from exactly there (hidden for flow-only attempts,
  // there is no action run to re-run)
  const timelineActions = useMemo(() => ({
    flowStart: isLastRun && flowAttempt?.stages.FLOW_START ? (
      <FeatureSlot
        slot="flow-retrigger"
        attrs={{
          project: run!.projectId.replace(/@github$/, ''),
          namespace: run!.namespace,
          label: 'rerun flow',
        }}
      />
    ) : undefined,
    masterStart: !run?.flowOnly && attempt?.stages.MASTER_START ? (
      <FeatureSlot
        slot="run-retrigger"
        attrs={{
          project: run!.projectId.replace(/@github$/, ''),
          namespace: run!.namespace,
          label: 'rerun serf',
        }}
      />
    ) : undefined,
  }), [isLastRun, flowAttempt, attempt, run]);

  const timelineItems = useMemo(
    () => (attempt
      ? buildTimelineItems(
          // the flow steps belong to the LEVEL-1 execution, the master/slave steps
          // to the LEVEL-2 attempt — the timeline shows both (keys are disjoint)
          { ...flowAttempt?.stages, ...attempt.stages },
          masterSteps,
          slaveSteps,
          colors.border,
          timelineActions,
        )
      : []),
    [attempt, flowAttempt, masterSteps, slaveSteps, colors.border, timelineActions]
  );

  const hideBtn = (
    <Button
      size="small"
      block
      icon={showHidden ? <EyeInvisibleOutlined /> : <EyeOutlined />}
      onClick={() => setShowHidden((v) => !v)}
    >
      {showHidden ? 'hide hidden' : `show hidden (${hidden.length})`}
    </Button>
  );

  return (
    <div style={{ background: colors.background, minHeight: 0, flex: 1, display: 'flex', flexDirection: 'column' }}>
      <Row gutter={16} style={{ flex: 1, minHeight: 0, marginLeft: 0, marginRight: 0 }}>
        <Col span={5} style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
            <Input
              allowClear
              placeholder="search project"
              prefix={<SearchOutlined style={{ color: colors.muted }} />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {hidden.length > 0 && hideBtn}
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
              <ProjectRow
                title="all projects"
                count={allVisibleCount}
                badge={newestVisibleRun ? STATUS_META[runStatus(newestVisibleRun)].badge : { status: 'default' }}
                selected={project === 'all'}
                onSelect={() => setProject('all')}
              />
              {visibleProjects.map((p) => {
                const isHidden = hidden.includes(p.projectId);
                return (
                  <ProjectRow
                    key={p.projectId}
                    title={p.projectId}
                    count={p.count}
                    namespaces={p.namespaces}
                    badge={STATUS_META[runStatus(p.lastRun)].badge}
                    selected={project === p.projectId}
                    dimmed={isHidden}
                    onSelect={() => setProject(p.projectId)}
                    onHide={isHidden ? undefined : () => hideProject(p.projectId)}
                    onUnhide={isHidden ? () => unhideProject(p.projectId) : undefined}
                  />
                );
              })}
              {visibleProjects.length === 0 && (
                <Text type="secondary" style={{ fontSize: 12 }}>no projects match</Text>
              )}
            </div>
          </div>
        </Col>
        <Col span={7} style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                <Text type="secondary" ellipsis style={{ flexShrink: 1, minWidth: 0 }}>{visibleRuns.length} runs</Text>
                <Select
                  size="small"
                  value={namespace}
                  onChange={changeNamespace}
                  style={{ flexShrink: 0, minWidth: 90 }}
                  options={[
                    { value: 'all', label: 'all ns' },
                    ...namespaces.map((ns) => ({ value: ns, label: ns })),
                  ]}
                />
              </div>
              <Space size={8} style={{ flexShrink: 0 }}>
                <Select
                  size="small"
                  value={autoReload}
                  onChange={changeAutoReload}
                  style={{ minWidth: 70 }}
                  options={[
                    { value: '-', label: '-' },
                    { value: '5', label: '5' },
                    { value: '10', label: '10' },
                  ]}
                />
                <Button size="small" loading={loading} onClick={() => loadRuns()}>
                  reload
                </Button>
              </Space>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            <List
              size="small"
              loading={loading}
              dataSource={visibleRuns}
              locale={{ emptyText: <Empty description="no deploy runs" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
              renderItem={(r) => {
                const meta = STATUS_META[runStatus(r)];
                const selected = r.workflowRunId === selectedId;
                return (
                  <div
                    key={r.workflowRunId}
                    onClick={() => setSelectedId(r.workflowRunId)}
                    style={{
                      cursor: 'pointer',
                      padding: '8px 10px',
                      marginBottom: 6,
                      borderRadius: 8,
                      border: `1px solid ${selected ? '#1677ff' : colors.border}`,
                      background: colors.surface,
                    }}
                  >
                    <Space size={6} wrap>
                      <Badge {...meta.badge} text={meta.label} />
                      <Text strong>{r.projectId}</Text>
                      <Tag>{r.namespace}</Tag>
                      {r.tag && <Text type="secondary">v{r.tag}</Text>}
                      {r.retriggered && (
                        <Tooltip title={`action retriggered ${r.retriggeredAt ? fmtDate(r.retriggeredAt) : ''}`}>
                          <Tag color="purple">action retriggered</Tag>
                        </Tooltip>
                      )}
                      {r.flowRetriggered && (
                        <Tooltip title={`flow retriggered ${r.flowRetriggeredAt ? fmtDate(r.flowRetriggeredAt) : ''}`}>
                          <Tag color="gold">flow retriggered</Tag>
                        </Tooltip>
                      )}
                    </Space>
                    <div
                      style={{
                        color: colors.text,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        marginTop: 2,
                      }}
                    >
                      {r.commitMessage || '—'}
                    </div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {fmtDate(r.startDate)} · {(() => {
                        const flowCount = r.flowAttempts?.length || 1;
                        return r.flowOnly
                          ? `run ${flowCount} | flow (no gh action yet)`
                          : `run ${flowCount} | ${r.workflowRunId.slice(-6)}`;
                      })()}
                    </Text>
                  </div>
                );
              }}
            />
            </div>
          </div>
        </Col>
        <Col span={12} style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          {!run ? (
            <Empty description="select a run" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1, minHeight: 0 }}>
              <div>
                <Space size={8} wrap>
                  <Title level={5} style={{ margin: 0 }}>
                    {run.projectId}
                  </Title>
                  <Tag>{run.namespace}</Tag>
                  {run.tag && <Tag color="blue">v{run.tag}</Tag>}
                  {run.flowOnly ? (
                    <Text code>flow run — gh action not started</Text>
                  ) : (
                    <Text code>run {run.workflowRunId}</Text>
                  )}
                  {run.runIds?.length > 1 && (
                    <Tooltip title={`reruns merged: ${run.runIds.join(', ')}`}>
                      <Tag color="cyan">{run.runIds.length} runs</Tag>
                    </Tooltip>
                  )}
                </Space>
                <div style={{ color: colors.text, marginTop: 4 }}>{run.commitMessage || '—'}</div>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {fmtRange(attempt?.startDate ?? run.startDate, attempt?.endDate ?? run.endDate)}
                </Text>
                {flowAttemptList.length > 1 && (
                  <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Button
                      size="small"
                      icon={<LeftOutlined />}
                      disabled={flowIdx === 0}
                      onClick={() => { setFlowAttemptIdx(flowIdx - 1); setAttemptIdx(null); }}
                    />
                    {flowAttemptList.map((_, i) => (
                      <Button
                        key={i}
                        size="small"
                        type={i === flowIdx ? 'primary' : 'default'}
                        onClick={() => { setFlowAttemptIdx(i); setAttemptIdx(null); }}
                        style={{ minWidth: 28 }}
                      >
                        {i + 1}
                      </Button>
                    ))}
                    <Button
                      size="small"
                      icon={<RightOutlined />}
                      disabled={flowIdx === flowAttemptList.length - 1}
                      onClick={() => { setFlowAttemptIdx(flowIdx + 1); setAttemptIdx(null); }}
                    />
                    <Text type="secondary" style={{ fontSize: 12, marginLeft: 4 }}>
                      flow {flowIdx + 1}/{flowAttemptList.length}
                    </Text>
                  </div>
                )}
                {attemptList.length > 1 && (
                  <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Button
                      size="small"
                      icon={<LeftOutlined />}
                      disabled={idx === 0}
                      onClick={() => setAttemptIdx(idx - 1)}
                    />
                    {attemptList.map((_, i) => (
                      <Button
                        key={i}
                        size="small"
                        type={i === idx ? 'primary' : 'default'}
                        onClick={() => setAttemptIdx(i)}
                        style={{ minWidth: 28 }}
                      >
                        {i + 1}
                      </Button>
                    ))}
                    <Button
                      size="small"
                      icon={<RightOutlined />}
                      disabled={idx === attemptList.length - 1}
                      onClick={() => setAttemptIdx(idx + 1)}
                    />
                    <Text type="secondary" style={{ fontSize: 12, marginLeft: 4 }}>
                      attempt {idx + 1}/{attemptList.length}
                    </Text>
                  </div>
                )}
              </div>
              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', wordBreak: 'break-word', minWidth: 0 }}>
                <Timeline mode="left" items={timelineItems} />
              </div>
            </div>
          )}
        </Col>
      </Row>
    </div>
  );
};

export default DeployTab;
