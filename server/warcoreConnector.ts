import http from 'node:http';
import https from 'node:https';
import type { DeepAssetAnalysis, HlCandle, HlLivePosition } from '../src/types/trading.ts';

export type WarcoreSignalAction = 'LONG' | 'SHORT' | 'HOLD' | 'CLOSE';

export interface WarcoreCompactPayload {
  symbol: string;
  tf: string;
  guide: string;
  scores: {
    unified: number;
    regime: string;
    localBias: 'LONG' | 'SHORT' | 'NEUTRAL';
    strategies: string[];
    rsi14: number;
    adx14: number;
    spreadBps: number;
    l2Imb: number;
    fundingApr: number;
    volOiRatio: number;
    sweep: string;
    traps: string[];
  };
  pos: {
    side: 'LONG' | 'SHORT';
    sz: number;
    entryPx: number;
    roePct: number;
  } | null;
  ohlcv: Array<[number, number, number, number, number, number]>;
}

export interface WarcoreInferenceResult {
  action: WarcoreSignalAction;
  symbol: string;
  confidence: number;
  stopLossPct?: number;
  takeProfitPct?: number;
  reason: string;
  modelUsed: string;
  latencyMs: number;
  ok: boolean;
  fallbackToLocal: boolean;
  coalesced?: boolean;
  circuitOpen?: boolean;
  error?: string;
}

export interface WarcoreStatusSnapshot {
  sovereignMode: 'STRICT' | 'FLEX';
  configured: boolean;
  baseUrl: string;
  model: string;
  connected: boolean;
  circuitOpen: boolean;
  circuitOpenRemainingMs: number;
  consecutiveFailures: number;
  lastLatencyMs: number;
  lastHeartbeatAtMs: number;
  lastError: string;
  inFlightSymbols: string[];
}

const DEFAULT_INFERENCE_TIMEOUT_MS = 700;
const CIRCUIT_BREAKER_THRESHOLD = 3;
const CIRCUIT_OPEN_MS = 5_000;
const HEARTBEAT_BASE_MS = 10_000;
const HEARTBEAT_MAX_BACKOFF_MS = 30_000;

export function isSovereignStrictMode(): boolean {
  const raw = (process.env.SOVEREIGN_MODE || 'STRICT').trim().toUpperCase();
  return raw !== 'OFF' && raw !== 'FALSE' && raw !== '0' && raw !== 'FLEX';
}

export function normalizeWarcoreBaseUrl(rawUrl?: string | null): string {
  const candidate = (
    rawUrl ||
    process.env.WARCORE_API_URL ||
    process.env.MODEL_SERVER_URL ||
    process.env.CUSTOM_AI_BASE_URL ||
    ''
  ).trim();
  if (!candidate) return '';

  let cleaned = candidate
    .replace(/\/chat\/completions\/?$/i, '')
    .replace(/\/+$/, '');

  // Prioritize loopback IPv4 when running on same host & avoid port 3000 (TUG777 web server)
  try {
    const parsed = new URL(cleaned.includes('://') ? cleaned : `http://${cleaned}`);
    if (parsed.hostname === 'localhost' || parsed.hostname === '0.0.0.0' || parsed.hostname === '::1') {
      parsed.hostname = '127.0.0.1';
    }
    if (
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      parsed.port === '3000'
    ) {
      // Never route inference back into the TUG777 HTTP server on port 3000
      return '';
    }
    // Reject Google Cloud / Vertex AI inference domains in STRICT sovereign mode
    if (
      isSovereignStrictMode() &&
      /(run\.app|googleapis\.com|aiplatform\.googleapis|vertexai)/i.test(parsed.hostname)
    ) {
      return '';
    }
    cleaned = parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }

  return cleaned;
}

export function resolveWarcoreModel(modelOverride?: string | null): string {
  return (
    (modelOverride || '').trim() ||
    (process.env.WARCORE_MODEL || '').trim() ||
    (process.env.CUSTOM_AI_MODEL || '').trim() ||
    'warcore-sentinel-v1'
  );
}

export function resolveWarcoreApiKey(): string {
  return (
    (process.env.WARCORE_API_KEY || '').trim() ||
    (process.env.CUSTOM_AI_API_KEY || '').trim() ||
    (process.env.TUG777_ENGINE_TOKEN || '').trim()
  );
}

export function normalizeWarcoreSymbol(coin: string): string {
  const upper = coin.trim().toUpperCase();
  if (!upper || upper === 'NONE') return 'BTC-PERP';
  return upper.endsWith('-PERP') ? upper : `${upper}-PERP`;
}

export function buildCompactWarcorePayload(params: {
  coin: string;
  timeframe: string;
  unifiedGuide?: string;
  deepAnalysis: DeepAssetAnalysis;
  fundingAprPct?: number;
  volOiRatio?: number;
  position?: HlLivePosition | null;
  candles: HlCandle[];
}): WarcoreCompactPayload {
  const compactCandles: Array<[number, number, number, number, number, number]> = (params.candles || [])
    .slice(-30)
    .map((c) => [
      Math.round(Number(c.t || 0)),
      Number(c.o || 0),
      Number(c.h || 0),
      Number(c.l || 0),
      Number(c.c || 0),
      Number(c.v || 0),
    ]);

  const d = params.deepAnalysis;
  const guideSnippet = (
    params.unifiedGuide ||
    'Sovereign TUG777: opera barridas reales con reclaim y confluencia >=2 estrategias; rechaza trampas/chop.'
  )
    .trim()
    .slice(0, 380);

  return {
    symbol: normalizeWarcoreSymbol(params.coin),
    tf: params.timeframe || '15m',
    guide: guideSnippet,
    scores: {
      unified: Math.round(d.unifiedScore),
      regime: d.regime,
      localBias: d.direction,
      strategies: (d.firedStrategies || []).slice(0, 10),
      rsi14: Number((d.rsi14 || 50).toFixed(1)),
      adx14: Number((d.adx14 || 0).toFixed(1)),
      spreadBps: Number((d.spreadBps || 0).toFixed(2)),
      l2Imb: Number((d.l2Imbalance || 0).toFixed(3)),
      fundingApr: Number((params.fundingAprPct || 0).toFixed(2)),
      volOiRatio: Number((params.volOiRatio || 0).toFixed(3)),
      sweep: d.sweepDirection || 'NONE',
      traps: (d.trapWarnings || []).slice(0, 4),
    },
    pos: params.position
      ? {
          side: params.position.side,
          sz: Number(Math.abs(params.position.szi).toFixed(6)),
          entryPx: Number(params.position.entryPx || 0),
          roePct: Number((params.position.returnOnEquity || 0).toFixed(2)),
        }
      : null,
    ohlcv: compactCandles,
  };
}

class WarcoreConnector {
  private readonly httpAgent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 10_000,
    maxSockets: 16,
    maxFreeSockets: 8,
  });

  private readonly httpsAgent = new https.Agent({
    keepAlive: true,
    keepAliveMsecs: 10_000,
    maxSockets: 16,
    maxFreeSockets: 8,
  });

  private inFlightBySymbol = new Set<string>();
  private consecutiveFailures = 0;
  private circuitOpenUntilMs = 0;
  private connected = false;
  private lastLatencyMs = 0;
  private lastHeartbeatAtMs = 0;
  private lastError = '';

  private targetBaseUrl = normalizeWarcoreBaseUrl();
  private targetModel = resolveWarcoreModel();

  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatStopped = true;
  private heartbeatFailStreak = 0;

  public configureTarget(opts?: { baseUrl?: string; model?: string }) {
    const resolvedUrl = normalizeWarcoreBaseUrl(opts?.baseUrl);
    if (resolvedUrl) {
      this.targetBaseUrl = resolvedUrl;
    } else if (opts?.baseUrl === '') {
      this.targetBaseUrl = normalizeWarcoreBaseUrl();
    }
    if (opts?.model && opts.model.trim()) {
      this.targetModel = resolveWarcoreModel(opts.model);
    } else {
      this.targetModel = resolveWarcoreModel();
    }
  }

  public resetCircuitBreaker() {
    this.consecutiveFailures = 0;
    this.circuitOpenUntilMs = 0;
    this.lastError = '';
  }

  public getStatus(): WarcoreStatusSnapshot {
    const now = Date.now();
    const baseUrl = this.targetBaseUrl || normalizeWarcoreBaseUrl();
    return {
      sovereignMode: isSovereignStrictMode() ? 'STRICT' : 'FLEX',
      configured: Boolean(baseUrl),
      baseUrl,
      model: this.targetModel || resolveWarcoreModel(),
      connected: this.connected && now >= this.circuitOpenUntilMs,
      circuitOpen: now < this.circuitOpenUntilMs,
      circuitOpenRemainingMs: Math.max(0, this.circuitOpenUntilMs - now),
      consecutiveFailures: this.consecutiveFailures,
      lastLatencyMs: this.lastLatencyMs,
      lastHeartbeatAtMs: this.lastHeartbeatAtMs,
      lastError: this.lastError,
      inFlightSymbols: Array.from(this.inFlightBySymbol),
    };
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const key = resolveWarcoreApiKey();
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Connection: 'keep-alive',
      ...extra,
    };
    if (key) {
      headers.Authorization = `Bearer ${key}`;
      headers['x-tug777-key'] = key;
    }
    return headers;
  }

  private requestPersistent(params: {
    url: string;
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
  }): Promise<{ status: number; bodyText: string; latencyMs: number }> {
    return new Promise((resolve, reject) => {
      let target: URL;
      try {
        target = new URL(params.url);
      } catch (err) {
        reject(err);
        return;
      }

      const isHttps = target.protocol === 'https:';
      const transport = isHttps ? https : http;
      const agent = isHttps ? this.httpsAgent : this.httpAgent;
      const started = performance.now();
      let settled = false;

      const req = transport.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || (isHttps ? 443 : 80),
          path: `${target.pathname}${target.search}`,
          method: params.method,
          headers: params.headers,
          agent,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            if (settled) return;
            settled = true;
            clearTimeout(hardTimer);
            const bodyText = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: res.statusCode || 0,
              bodyText,
              latencyMs: Math.max(1, Math.round(performance.now() - started)),
            });
          });
          res.on('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(hardTimer);
            reject(err);
          });
        }
      );

      // Force TCP_NODELAY so small trading payloads ship immediately without Nagle delay
      req.on('socket', (socket) => {
        try {
          socket.setNoDelay(true);
          socket.setKeepAlive(true, 10_000);
        } catch {
          // ignore on mock/closed socket
        }
      });

      const hardTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const err = new Error(`WarCore timeout (${params.timeoutMs}ms)`);
        err.name = 'TimeoutError';
        req.destroy(err);
        reject(err);
      }, params.timeoutMs);

      req.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        reject(err);
      });

      if (params.body) {
        req.write(params.body);
      }
      req.end();
    });
  }

  private recordSuccess(latencyMs: number) {
    this.consecutiveFailures = 0;
    this.circuitOpenUntilMs = 0;
    this.connected = true;
    this.lastLatencyMs = latencyMs;
    this.lastError = '';
  }

  private recordFailure(reason: string, latencyMs = 0) {
    this.consecutiveFailures += 1;
    this.connected = false;
    this.lastError = reason;
    if (latencyMs > 0) this.lastLatencyMs = latencyMs;
    if (this.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      this.circuitOpenUntilMs = Date.now() + CIRCUIT_OPEN_MS;
    }
  }

  public async checkHealth(baseUrlOverride?: string, timeoutMs = 1500): Promise<{
    ok: boolean;
    status: number;
    latencyMs: number;
    endpoint: string;
    error?: string;
  }> {
    const base = normalizeWarcoreBaseUrl(baseUrlOverride) || this.targetBaseUrl;
    if (!base) {
      return { ok: false, status: 0, latencyMs: 0, endpoint: '', error: 'WarCore URL no configurada' };
    }

    const candidates = base.endsWith('/v1')
      ? [`${base}/models`, `${base.replace(/\/v1$/i, '')}/health`]
      : [`${base}/v1/models`, `${base}/health`];

    let lastStatus = 0;
    let lastErr = '';
    for (const url of candidates) {
      try {
        const res = await this.requestPersistent({
          url,
          method: 'GET',
          headers: this.buildHeaders(),
          timeoutMs,
        });
        lastStatus = res.status;
        this.lastHeartbeatAtMs = Date.now();
        if (res.status >= 200 && res.status < 300) {
          this.recordSuccess(res.latencyMs);
          return { ok: true, status: res.status, latencyMs: res.latencyMs, endpoint: url };
        }
        lastErr = `HTTP ${res.status}`;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    this.lastHeartbeatAtMs = Date.now();
    this.recordFailure(lastErr || `HTTP ${lastStatus}`);
    return {
      ok: false,
      status: lastStatus,
      latencyMs: this.lastLatencyMs,
      endpoint: candidates[0] || base,
      error: lastErr || `HTTP ${lastStatus}`,
    };
  }

  public async warmUp(opts?: { baseUrl?: string; model?: string }): Promise<boolean> {
    if (opts) this.configureTarget(opts);
    const base = this.targetBaseUrl || normalizeWarcoreBaseUrl();
    if (!base) return false;
    const h = await this.checkHealth(base, 1500);
    return h.ok;
  }

  public startHeartbeat(opts?: { baseUrl?: string; model?: string }) {
    if (opts) this.configureTarget(opts);
    this.stopHeartbeat();
    this.heartbeatStopped = false;
    this.heartbeatFailStreak = 0;

    const scheduleNext = (delayMs: number) => {
      if (this.heartbeatStopped) return;
      this.heartbeatTimer = setTimeout(async () => {
        if (this.heartbeatStopped) return;
        const base = this.targetBaseUrl || normalizeWarcoreBaseUrl();
        if (!base) {
          scheduleNext(HEARTBEAT_BASE_MS);
          return;
        }
        const res = await this.checkHealth(base, 1500);
        if (res.ok) {
          this.heartbeatFailStreak = 0;
          scheduleNext(HEARTBEAT_BASE_MS);
        } else {
          this.heartbeatFailStreak += 1;
          const exp = Math.min(
            HEARTBEAT_MAX_BACKOFF_MS,
            HEARTBEAT_BASE_MS * Math.pow(2, Math.min(this.heartbeatFailStreak - 1, 2))
          );
          const jitter = 0.75 + Math.random() * 0.5;
          scheduleNext(Math.round(exp * jitter));
        }
      }, delayMs);
    };

    void this.warmUp().finally(() => {
      if (!this.heartbeatStopped) {
        scheduleNext(HEARTBEAT_BASE_MS);
      }
    });
  }

  public stopHeartbeat() {
    this.heartbeatStopped = true;
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private normalizeAction(raw: unknown): WarcoreSignalAction {
    const s = String(raw || '').trim().toUpperCase();
    if (s === 'BUY' || s === 'LONG') return 'LONG';
    if (s === 'SELL' || s === 'SHORT') return 'SHORT';
    if (s === 'CLOSE' || s === 'EXIT') return 'CLOSE';
    return 'HOLD';
  }

  public async inferPairSignal(params: {
    coin: string;
    payload: WarcoreCompactPayload;
    baseUrlOverride?: string;
    modelOverride?: string;
    timeoutMs?: number;
  }): Promise<WarcoreInferenceResult> {
    const symbol = normalizeWarcoreSymbol(params.coin);
    const base = normalizeWarcoreBaseUrl(params.baseUrlOverride) || this.targetBaseUrl;
    const model = resolveWarcoreModel(params.modelOverride || this.targetModel);
    const timeoutMs = Math.max(150, Math.min(800, params.timeoutMs ?? DEFAULT_INFERENCE_TIMEOUT_MS));

    if (!base) {
      return {
        action: 'HOLD',
        symbol,
        confidence: params.payload.scores.unified,
        reason: 'WarCore endpoint no configurado; operando con Motor Local 10-Estrategias.',
        modelUsed: `${model} [LOCAL_ONLY]`,
        latencyMs: 0,
        ok: false,
        fallbackToLocal: true,
        error: 'No base URL',
      };
    }

    const now = Date.now();
    if (now < this.circuitOpenUntilMs) {
      return {
        action: 'HOLD',
        symbol,
        confidence: 0,
        reason: `Circuit breaker WarCore abierto (${Math.ceil((this.circuitOpenUntilMs - now) / 1000)}s); HOLD seguro / fallback local.`,
        modelUsed: `${model} [CIRCUIT_OPEN]`,
        latencyMs: 0,
        ok: false,
        fallbackToLocal: true,
        circuitOpen: true,
      };
    }

    // Request Coalescing: max 1 in-flight inference per symbol (discard duplicates without queueing)
    if (this.inFlightBySymbol.has(symbol)) {
      return {
        action: 'HOLD',
        symbol,
        confidence: 0,
        reason: `Request coalescing activo para ${symbol}: consulta previa en vuelo.`,
        modelUsed: `${model} [COALESCED]`,
        latencyMs: 0,
        ok: false,
        fallbackToLocal: true,
        coalesced: true,
      };
    }

    this.inFlightBySymbol.add(symbol);
    const targetUrl = base.endsWith('/chat/completions')
      ? base
      : base.endsWith('/v1')
      ? `${base}/chat/completions`
      : `${base}/v1/chat/completions`;

    const requestBody = JSON.stringify({
      model,
      temperature: 0.1,
      max_tokens: 180,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'Eres WarCore Sovereign Engine. Analiza scores, OHLCV compacto [t,o,h,l,c,v] y posicion; responde SOLO JSON: {"signal":"BUY"|"SELL"|"HOLD"|"CLOSE","confidence":0-100,"stop_loss":number,"take_profit":number,"reason":"texto breve"}.',
        },
        {
          role: 'user',
          content: JSON.stringify(params.payload),
        },
      ],
    });

    try {
      const res = await this.requestPersistent({
        url: targetUrl,
        method: 'POST',
        headers: this.buildHeaders({
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(requestBody)),
        }),
        body: requestBody,
        timeoutMs,
      });

      if (res.status < 200 || res.status >= 300) {
        const errMsg = `WarCore HTTP ${res.status}: ${res.bodyText.slice(0, 140)}`;
        this.recordFailure(errMsg, res.latencyMs);
        return {
          action: 'HOLD',
          symbol,
          confidence: 0,
          reason: `${errMsg} -> HOLD / fallback local`,
          modelUsed: `${model} [HTTP_${res.status}]`,
          latencyMs: res.latencyMs,
          ok: false,
          fallbackToLocal: true,
          circuitOpen: Date.now() < this.circuitOpenUntilMs,
          error: errMsg,
        };
      }

      const outer = JSON.parse(res.bodyText) as {
        choices?: Array<{ message?: { content?: string } }>;
        signal?: string;
        action?: string;
        confidence?: number;
        stop_loss?: number;
        take_profit?: number;
        reason?: string;
      };

      const rawContent = outer?.choices?.[0]?.message?.content;
      const parsed = rawContent
        ? (JSON.parse(rawContent.replace(/```json|```/gi, '').trim()) as Record<string, unknown>)
        : (outer as Record<string, unknown>);

      const action = this.normalizeAction(parsed.signal ?? parsed.action);
      const confidenceRaw = Number(parsed.confidence ?? params.payload.scores.unified);
      const confidence = Number.isFinite(confidenceRaw)
        ? Math.max(0, Math.min(100, confidenceRaw <= 1 ? Math.round(confidenceRaw * 100) : Math.round(confidenceRaw)))
        : params.payload.scores.unified;
      const stopLoss = Number(parsed.stop_loss ?? parsed.slPct ?? 0);
      const takeProfit = Number(parsed.take_profit ?? parsed.tpPct ?? 0);

      this.recordSuccess(res.latencyMs);
      return {
        action,
        symbol,
        confidence,
        ...(Number.isFinite(stopLoss) && stopLoss > 0 ? { stopLossPct: stopLoss } : {}),
        ...(Number.isFinite(takeProfit) && takeProfit > 0 ? { takeProfitPct: takeProfit } : {}),
        reason: String(parsed.reason || `WarCore ${model} -> ${action} (${confidence}%)`),
        modelUsed: `WarCore (${model})`,
        latencyMs: res.latencyMs,
        ok: true,
        fallbackToLocal: false,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.recordFailure(msg);
      return {
        action: 'HOLD',
        symbol,
        confidence: 0,
        reason: `WarCore fallback (${msg}) -> HOLD / Motor Local`,
        modelUsed: `${model} [TIMEOUT_ERR]`,
        latencyMs: timeoutMs,
        ok: false,
        fallbackToLocal: true,
        circuitOpen: Date.now() < this.circuitOpenUntilMs,
        error: msg,
      };
    } finally {
      this.inFlightBySymbol.delete(symbol);
    }
  }

  public async chatCompletion(params: {
    baseUrlOverride?: string;
    modelOverride?: string;
    systemPrompt: string;
    userContent: string;
    expectJson?: boolean;
    timeoutMs?: number;
    maxTokens?: number;
  }): Promise<{ text: string; modelUsed: string; latencyMs: number }> {
    const base = normalizeWarcoreBaseUrl(params.baseUrlOverride) || this.targetBaseUrl;
    const model = resolveWarcoreModel(params.modelOverride || this.targetModel);
    if (!base) {
      throw new Error(
        'Falta endpoint WarCore/OpenAI v1 (configura WARCORE_API_URL o Endpoint Base URL en el panel).'
      );
    }

    const now = Date.now();
    if (now < this.circuitOpenUntilMs) {
      throw new Error(`Circuit breaker WarCore abierto (${Math.ceil((this.circuitOpenUntilMs - now) / 1000)}s).`);
    }

    const targetUrl = base.endsWith('/chat/completions')
      ? base
      : base.endsWith('/v1')
      ? `${base}/chat/completions`
      : `${base}/v1/chat/completions`;

    const requestBody = JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: params.maxTokens ?? 450,
      ...(params.expectJson ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userContent },
      ],
    });

    const timeoutMs = Math.max(400, Math.min(12_000, params.timeoutMs ?? 2500));
    try {
      const res = await this.requestPersistent({
        url: targetUrl,
        method: 'POST',
        headers: this.buildHeaders({
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(requestBody)),
        }),
        body: requestBody,
        timeoutMs,
      });

      if (res.status < 200 || res.status >= 300) {
        const msg = `WarCore HTTP ${res.status}: ${res.bodyText.slice(0, 220)}`;
        this.recordFailure(msg, res.latencyMs);
        throw new Error(msg);
      }

      const json = JSON.parse(res.bodyText) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = json?.choices?.[0]?.message?.content ?? '';
      this.recordSuccess(res.latencyMs);
      return {
        text: content,
        modelUsed: `WarCore (${model})`,
        latencyMs: res.latencyMs,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.recordFailure(msg);
      throw err;
    }
  }
}

export const warcoreConnector = new WarcoreConnector();
