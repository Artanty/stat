import 'dotenv/config'
import { gatedFetch } from './feat-gate';
// safe api v2 emits app envs PRJ_-prefixed (PRJ_BACKEND_URL); the unprefixed
// fallback keeps the local dev .env working
const API_URL = process.env.PRJ_BACKEND_URL || process.env.BACKEND_URL

export interface GetDeployRunsRequest {
  projectId?: string;
  workflowRunId?: string;
  dateRange?: { startDate?: string; endDate?: string };
  limit?: number;
}

export interface DeployEvent {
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

export type DeployStage = 'FLOW_START' | 'FLOW_END' | 'FLOW_ERROR' | 'MASTER_START' | 'MASTER_END' | 'MASTER_ERROR' | 'SLAVE_START' | 'SLAVE_END' | 'SLAVE_ERROR' | 'RUNTIME_START'

// one execution attempt of a run — a retriggered run re-runs the whole workflow
// under the SAME workflowRunId; attempts are ordered oldest → newest
export interface DeployAttempt {
  startDate: string;
  endDate: string;
  hasError: boolean;
  stages: Partial<Record<DeployStage, DeployEvent>>;
  events: DeployEvent[];
}

// one flow execution (level 1 of the timeline): the webhook-side run incl. its
// master attempts (level 2). A flow rerun (/trigger-latest) or a defer-resume
// (noy wake-and-callback) opens a new one
export interface DeployFlowAttempt {
  startDate: string;
  endDate: string;
  hasError: boolean;
  stages: Partial<Record<DeployStage, DeployEvent>>;
  events: DeployEvent[];
  attempts: DeployAttempt[];
}

export interface DeployRun {
  // latest real gh run id merged into this card; `flow:<firstEventId>` for flow-only
  workflowRunId: string;
  // every gh run id merged into the card — a rerun of the same tag never duplicates the card
  runIds: string[];
  projectId: string;
  namespace: string;
  commitMessage: string | null;
  tag: string;
  workflowRef: string | null;
  workflowFile: string;
  apiVersion: string;
  runUrl: string | null;
  startDate: string;
  endDate: string;
  hasError: boolean;
  // gh-action rerun (flow /retrigger — reRunWorkflow, same run id)
  retriggered: boolean;
  retriggeredAt: string | null;
  // flow rerun (flow /trigger-latest — fresh flow execution + fresh serf dispatch)
  flowRetriggered: boolean;
  flowRetriggeredAt: string | null;
  stages: Partial<Record<DeployStage, DeployEvent>>;
  events: DeployEvent[];
  // flattened master attempts (back-compat)
  attempts: DeployAttempt[];
  // level-1 timeline: one entry per flow execution for the tag
  flowAttempts: DeployFlowAttempt[];
  // run exists only from flow (webhook) telemetry — no real workflowRunId, nothing to retrigger
  flowOnly: boolean;
}

export const getDeployRuns = async (payload?: GetDeployRunsRequest): Promise<DeployRun[]> => {
  try {
    const response = await gatedFetch(`${API_URL}/get-deploy-runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: payload ? JSON.stringify(payload) : null,
    });
    if (!response.ok) {
      throw new Error('Network response was not ok');
    }
    const { data } = await response.json();
    return data as DeployRun[];
  } catch (error: any) {
    throw new Error(`Error fetching data: ${error.message}`);
  }
};
