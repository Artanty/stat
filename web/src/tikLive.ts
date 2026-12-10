/**
 * tik live state-hash listener — keeps the runs view fresh without polling.
 *
 * Chain (see stat DECISIONS.md 2026-11-29): every successful /add-event to stat@back
 * fires the feat `callback`, which bumps the tik pool entry `stat__statehash`
 * (cur = current-time string). tik broadcasts its pool config to every SSE listener
 * once a second; this module holds ONE listener connection (fetch-streaming — native
 * EventSource cannot send the Authorization header), diffs the hash against the
 * previous value and calls onChange on every change (DeployTab reloads the runs).
 *
 * The pool exists only while at least one listener is connected; connecting
 * (re)creates it. Silent no-op when TIK_URL/TIK_TOKEN are unset — dormant by default,
 * same doctrine as the back's FEAT_CALLBACK rows.
 *
 * Auth: tik's Bearer + x-web-host-url scheme (storage file provisioned via tik's
 * save-temp). The host-url value is just a storage KEY shared by the browser and the
 * back's callback headers — dev ports are random, so a constant is used instead of
 * location.origin (TIK_WEB_URL overrides; default = the prod web origin).
 */

const ENTRY_PREFIX = 'stat';
const ENTRY_ID = 'statehash';
const POOL_ID = 'stat';

interface TikSseMessage {
  type?: string;
  config?: unknown;
}

/** stat__statehash cur value from a tik pool config ('default' = untouched pool). */
export function extractStateHash(config: unknown): string | null {
  if (typeof config !== 'object' || config === null) return null;
  const entry = (config as Record<string, unknown>)[`${ENTRY_PREFIX}__${ENTRY_ID}`];
  if (typeof entry !== 'object' || entry === null) return null;
  const cur = (entry as Record<string, unknown>).cur;
  return typeof cur === 'string' ? cur : null;
}

export interface TikLiveOptions {
  onChange: () => void;
  onStatus?: (status: 'connecting' | 'live' | 'error') => void;
}

/**
 * Connect and keep the listener alive (reconnect with backoff on drop).
 * Returns the stop function. No-op when env rows are missing.
 */
export function connectTikLive(opts: TikLiveOptions): () => void {
  const tikUrl = (process.env.PRJ_TIK_URL ?? process.env.TIK_URL ?? '').trim();
  const token = (process.env.PRJ_TIK_TOKEN ?? process.env.TIK_TOKEN ?? '').trim();
  if (tikUrl === '' || token === '') return () => {};
  const hostUrl = (process.env.TIK_WEB_URL ?? '').trim() || 'https://stat.twc1.net';
  const base = tikUrl.replace(/\/+$/, '');

  const controller = new AbortController();
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let prevHash: string | null = null;

  const connect = async () => {
    if (stopped) return;
    opts.onStatus?.('connecting');
    try {
      const res = await fetch(`${base}/sse/${POOL_ID}`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'x-web-host-url': hostUrl,
          'Accept': 'text/event-stream',
        },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`tik sse HTTP ${res.status}`);
      opts.onStatus?.('live');
      attempt = 0;

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done || stopped) break;
        buffer += decoder.decode(value, { stream: true });
        let sep: number;
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            let msg: TikSseMessage;
            try {
              msg = JSON.parse(line.slice(5).trim()) as TikSseMessage;
            } catch {
              continue; // non-JSON frame — ignore
            }
            const hash = extractStateHash(msg.config);
            if (hash === null) continue;
            if (prevHash !== null && hash !== prevHash) opts.onChange();
            prevHash = hash;
          }
        }
      }
      // stream ended (server closed / pool cleaned) — fall through to reconnect
    } catch (e: any) {
      if (stopped || controller.signal.aborted) return;
      console.log(`tik live: ${e?.message ?? e}`);
      opts.onStatus?.('error');
    }
    if (!stopped) {
      attempt += 1;
      const delay = Math.min(1000 * attempt, 5000);
      retryTimer = setTimeout(() => void connect(), delay);
    }
  };

  void connect();

  return () => {
    stopped = true;
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    controller.abort();
  };
}
