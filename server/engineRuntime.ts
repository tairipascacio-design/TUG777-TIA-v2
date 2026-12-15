import fs from 'fs';
import path from 'path';
import type { WebSocket } from 'ws';
import type {
  AiBrainDecision,
  AiMemoryEntry,
  BotConfigData,
  DeepAssetAnalysis,
  EngineStateSnapshot,
  EngineWsMessage,
  HlAccountSummary,
  HlAssetMarket,
  HlCandle,
  HlL2Level,
  HlLivePosition,
  HlNetwork,
  HlUserFill,
  OrderExecutionTelemetry,
  OrderFillStatus,
  StrategyPlaybookItem,
} from '../src/types/trading.ts';
import {
  DEFAULT_STRATEGY_PLAYBOOK,
  buildDbTradingHistorySummary,
  computeDynamicOrderNotionalUsd,
  evaluateOpenPositionManagement,
  evaluateProfessionalEntryGate,
  evaluateUnifiedDeepSetup,
  optimizeEntryDecision,
} from '../src/services/strategyEngine.ts';
import { evaluateMevShield } from '../src/services/hyperliquidClient.ts';
import { computeQuantConfluence } from '../src/utils/quantConfluence.ts';
import {
  buildCompactWarcorePayload,
  isSovereignStrictMode,
  normalizeWarcoreBaseUrl,
  resolveWarcoreModel,
  warcoreConnector,
} from './warcoreConnector.ts';
import { HyperliquidWsClient } from './hyperliquidWs.ts';
import {
  clampIocSlippageBps,
  getBackendSignerAddress,
  getRegisteredTugPositionMeta,
  getRegistryCounts,
  hasRegisteredTugPosition,
  isBackendSignerConfigured,
  isKnownTugOrder,
  isTugCloid,
  registerTugOrder,
  setBackendSignerKey,
  submitEntryWithNativeTpsl,
  submitReduceOnlyClose,
} from './hyperliquidExec.ts';
import {
  DEFAULT_MCLOUD_BASE_URL,
  emitMcloudEvent,
  normalizeMcloudBaseUrl,
  probeMcloudHealth,
  saveMcloudKvObject,
} from './mcloudClient.ts';

const CONFIG_PATH = path.resolve(process.cwd(), 'data', 'engine-config.json');

const HL_REST_BASE: Record<HlNetwork, string> = {
  mainnet: 'https://api.hyperliquid.xyz',
  testnet: 'https://api.hyperliquid-testnet.xyz',
};

function defaultEngineConfig(): BotConfigData {
  const envNet = process.env.HL_NETWORK === 'testnet' ? 'testnet' : 'mainnet';
  const sovereignStrict = isSovereignStrictMode();
  const envWarcoreUrl = normalizeWarcoreBaseUrl();
  const envWarcoreModel = resolveWarcoreModel();
  return {
    ownerId: 'tug777-engine',
    mode: 'strategy_ai',
    aiEnabled: false, // ALWAYS boots PAUSED
    network: envNet,
    masterWalletAddress: (process.env.HL_MASTER_ADDRESS || '').trim(),
    mevShieldEnabled: true,
    maxSlippageBps: 15,
    maxOracleDeviationBps: 35,
    riskPerTradeUsd: 50,
    soundEnabled: true,
    aiProvider: sovereignStrict || envWarcoreUrl ? 'custom_ai' : 'gemini',
    customAiUrl: envWarcoreUrl,
    customAiModel: envWarcoreModel,
    customSystemPrompt: '',
    scanIntervalSec: 45,
    minConfidence: 65,
    minQuantScore: 65,
    minVolumeM: 5,
    tpPct: 3.5,
    slPct: 0.85,
    useDeepThinking: false,
    useSearchGrounding: false,
    sizingMode: 'equity_pct',
    capitalPctPerTrade: 15,
    maxOpenPositions: 2,
    leverage: 10,
    trailingStopEnabled: true,
    autoManagePositions: true,
    riskPerTradePct: 0.35,
    dailyMaxLossPct: 2.5,
    killSwitchEnabled: false,
    geminiModel: 'auto',
    globalBiasLock: 'AMBOS',
    pairBiasLocksJson: '{}',
    useAloEntries: false,
    minOrderUsdFloor: 12,
    streakCooldownHours: 3,
    watchlistCoinsCsv: 'BTC,ETH,SOL,HYPE',
    mcloudEnabled: true,
    mcloudUrl: normalizeMcloudBaseUrl(process.env.MCLOUD_URL || DEFAULT_MCLOUD_BASE_URL),
  };
}

interface PersistedEngineDiskState {
  config: BotConfigData;
  autoResumeInCloud: boolean;
  playbook?: StrategyPlaybookItem[];
  memories?: AiMemoryEntry[];
}

function buildDefaultPlaybook(): StrategyPlaybookItem[] {
  return DEFAULT_STRATEGY_PLAYBOOK.map((d) => ({
    ...d,
    ownerId: 'engine',
    wins: 0,
    losses: 0,
    totalPnlUsd: 0,
    updatedAtMs: Date.now(),
  }));
}

function loadPersistedDiskState(): PersistedEngineDiskState {
  const base = defaultEngineConfig();
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as
        | (Partial<PersistedEngineDiskState> & Partial<BotConfigData>)
        | null;
      if (raw) {
        const rawCfg = raw.config ? raw.config : raw;
        const autoResumeInCloud = Boolean(raw.autoResumeInCloud);
        const sovereignStrict = isSovereignStrictMode();
        const mergedUrl = normalizeWarcoreBaseUrl(rawCfg.customAiUrl || base.customAiUrl);
        const mergedModel = resolveWarcoreModel(rawCfg.customAiModel || base.customAiModel);
        return {
          config: {
            ...base,
            ...rawCfg,
            aiProvider: sovereignStrict ? 'custom_ai' : rawCfg.aiProvider || base.aiProvider,
            customAiUrl: mergedUrl,
            customAiModel: mergedModel,
            useSearchGrounding: sovereignStrict ? false : Boolean(rawCfg.useSearchGrounding),
            aiEnabled: autoResumeInCloud,
            mcloudUrl: normalizeMcloudBaseUrl(rawCfg.mcloudUrl || base.mcloudUrl),
          },
          autoResumeInCloud,
          playbook: Array.isArray(raw.playbook) && raw.playbook.length > 0 ? raw.playbook : undefined,
          memories: Array.isArray(raw.memories) ? raw.memories.slice(0, 60) : undefined,
        };
      }
    }
  } catch {
    // ignore read error
  }
  return { config: base, autoResumeInCloud: false };
}

function saveEngineDiskState(state: PersistedEngineDiskState) {
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(
      CONFIG_PATH,
      JSON.stringify(
        {
          config: { ...state.config, aiEnabled: state.autoResumeInCloud },
          autoResumeInCloud: state.autoResumeInCloud,
          playbook: state.playbook?.slice(0, 15),
          memories: state.memories?.slice(0, 60),
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // ignore read-only FS
  }
}

function parseWatchlist(csv: string): string[] {
  const items = (csv || 'BTC,ETH,SOL,HYPE')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  return items.length > 0 ? Array.from(new Set(items)).slice(0, 12) : ['BTC', 'ETH', 'SOL', 'HYPE'];
}

export class Tug777EngineRuntime {
  private diskBoot = loadPersistedDiskState();
  private config: BotConfigData = this.diskBoot.config;
  private autoResumeInCloud = this.diskBoot.autoResumeInCloud;
  private playbook: StrategyPlaybookItem[] = this.diskBoot.playbook || buildDefaultPlaybook();
  private memories: AiMemoryEntry[] = this.diskBoot.memories || [];
  private enginePaused = true;
  private pauseReason = 'Motor iniciado en PAUSA (solo lectura). Actívalo manualmente para operar.';
  private started = false;

  private selectedCoin = 'BTC';
  private selectedInterval: '1m' | '5m' | '15m' | '1h' | '4h' = '15m';
  private markets: HlAssetMarket[] = [];
  private l2Books = new Map<string, { bids: HlL2Level[]; asks: HlL2Level[] }>();
  private l2UpdatedAtByCoin = new Map<string, number>();
  private l2LastError: string | null = null;
  private l2UpdatedAtMs = 0;
  private candlesByKey = new Map<string, HlCandle[]>();
  private candlesUpdatedAt = new Map<string, number>();
  private accountSummary: HlAccountSummary | null = null;
  private fills: HlUserFill[] = [];
  private openOrderCloidsByCoin = new Map<string, string[]>();
  private lastDecision: AiBrainDecision | null = null;

  private wsClient: HyperliquidWsClient | null = null;
  private wsConnected = false;
  private wsUrl = '';
  private wsLatencyMs = 0;
  private lastWsEventAtMs = 0;
  private hlRestFallbackMs = 0;

  private mcloudConnected = false;
  private mcloudLastStatus = 'Sin verificar';
  private streakCooldownUntilMs = 0;
  private recentEntryZones: Array<{ coin: string; px: number; ts: number }> = [];
  private positionPeaks = new Map<string, { peakMovePct: number; partialStage: number }>();

  private confirmTimesHistory: number[] = [];
  private detectExecTimesHistory: number[] = [];

  private telemetry: OrderExecutionTelemetry = {
    activeRoute: 'TUG777-ENGINE',
    lastCoin: null,
    lastSide: null,
    lastStatus: 'IDLE',
    lastFillStatus: 'IDLE',
    lastL2PrecheckMs: 0,
    lastSignMs: 0,
    lastExchangeRttMs: 0,
    lastE2eConfirmMs: 0,
    lastFillVerifyMs: 0,
    lastDetectToSendMs: 0,
    lastDetectToExecMs: 0,
    lastFilledAvgPx: 0,
    lastRejectReason: '',
    avgConfirmMs: 0,
    minConfirmMs: 0,
    maxConfirmMs: 0,
    avgDetectToExecMs: 0,
    maxDetectToExecMs: 0,
    baselineAvgMs: 0,
    recent5AvgMs: 0,
    degradationPct: 0,
    degradationAlert: false,
    totalConfirmed: 0,
    totalFilledConfirmed: 0,
    totalAckOnly: 0,
    totalRejected: 0,
    totalMevEvaluated: 0,
    totalBlockedByMev: 0,
    lastSpreadBps: 0,
    lastOracleDiffBps: 0,
    lastDirectionalDepthUsd: 0,
    lastMevReason: 'Motor TUG777 listo en espera de activación.',
    updatedAtMs: Date.now(),
  };

  private recentLogs: EngineStateSnapshot['recentLogs'] = [];
  private clients = new Set<WebSocket>();
  private scanTimer: ReturnType<typeof setInterval> | null = null;
  private positionManagerTimer: ReturnType<typeof setInterval> | null = null;
  private accountTimer: ReturnType<typeof setInterval> | null = null;
  private mcloudTimer: ReturnType<typeof setInterval> | null = null;
  private scanInFlight = false;
  private posManageInFlight = false;
  private lastMidsBroadcastAt = 0;

  public start() {
    if (this.started) return;
    this.started = true;

    const canAutoResume =
      this.autoResumeInCloud &&
      isBackendSignerConfigured() &&
      this.config.globalBiasLock !== 'PAUSA';

    if (canAutoResume) {
      this.enginePaused = false;
      this.config.aiEnabled = true;
      this.pauseReason = '';
      this.addLog(
        'EXEC',
        'SOVEREIGN_RESUME',
        'SYSTEM',
        'Motor 24/7 Sovereign reanudado automáticamente. Operando en segundo plano sin bloqueos.'
      );
    } else {
      this.enginePaused = true;
      this.config.aiEnabled = false;
      this.addLog(
        'INFO',
        'ENGINE_BOOT',
        'SYSTEM',
        `tug777-engine (${isSovereignStrictMode() ? 'SOVEREIGN_MODE=STRICT' : 'FLEX'}) iniciado en PAUSA. Feed WS Hyperliquid y WarCore conectando...`
      );
    }

    const watchlist = parseWatchlist(this.config.watchlistCoinsCsv);
    if (!watchlist.includes(this.selectedCoin)) {
      this.selectedCoin = watchlist[0] || 'BTC';
    }

    this.wsClient = new HyperliquidWsClient(
      {
        network: this.config.network,
        selectedCoin: this.selectedCoin,
        selectedInterval: this.selectedInterval,
        watchlistCoins: watchlist,
        userAddress: this.config.masterWalletAddress,
      },
      {
        onMids: (mids, ts) => this.handleWsMids(mids, ts),
        onL2Book: (coin, bids, asks, ts) => this.handleWsL2(coin, bids, asks, ts),
        onCandle: (coin, interval, candle, ts) => this.handleWsCandle(coin, interval, candle, ts),
        onUserEvents: (_ev, ts) => {
          this.lastWsEventAtMs = ts;
          if (this.config.masterWalletAddress) {
            void this.refreshAccountState();
          }
        },
        onStatusChange: (status) => {
          this.wsConnected = status.connected;
          this.wsUrl = status.wsUrl;
          this.wsLatencyMs = status.wsLatencyMs;
          if (!status.connected && status.reason) {
            this.l2LastError = `WS L2 desconectado: ${status.reason}`;
          }
        },
        onError: (channel, detail) => {
          const msg = `[${channel}] ${detail}`;
          if (this.l2LastError !== msg) {
            this.l2LastError = msg;
            this.addLog('WARN', 'L2_ENGINE', this.selectedCoin, msg);
          }
        },
      }
    );
    this.wsClient.start();

    // Start WarCore persistent HTTP/HTTPS warm-up & 10s heartbeat (non-blocking)
    warcoreConnector.startHeartbeat({
      baseUrl: this.config.customAiUrl,
      model: this.config.customAiModel,
    });

    void this.bootstrapRestData();
    void this.checkMcloudConnection().catch(() => {});

    this.accountTimer = setInterval(() => {
      if (this.config.masterWalletAddress) {
        void this.refreshAccountState();
      }
      if (this.markets.length === 0) {
        void this.bootstrapRestData();
      }
    }, 15_000);

    this.mcloudTimer = setInterval(() => {
      if (this.config.mcloudEnabled) {
        void this.checkMcloudConnection().catch(() => {});
      }
    }, 60_000);

    // High-priority decoupled risk guard (SL/TP1-3/Trailing/BE/KillSwitch) every 1.5s using in-memory WS ticks
    this.positionManagerTimer = setInterval(() => {
      if (!this.enginePaused && this.config.aiEnabled && this.config.autoManagePositions) {
        void this.runCloudPositionManagerCycle();
      }
    }, 1_500);

    this.rescheduleScanLoop();
  }

  public stop() {
    this.wsClient?.stop();
    warcoreConnector.stopHeartbeat();
    if (this.scanTimer) clearInterval(this.scanTimer);
    if (this.positionManagerTimer) clearInterval(this.positionManagerTimer);
    if (this.accountTimer) clearInterval(this.accountTimer);
    if (this.mcloudTimer) clearInterval(this.mcloudTimer);
    this.started = false;
  }

  public attachWsClient(ws: WebSocket) {
    this.clients.add(ws);
    try {
      ws.send(
        JSON.stringify({
          type: 'snapshot',
          payload: this.getSnapshot(),
          ts: Date.now(),
        } satisfies EngineWsMessage)
      );
    } catch {
      this.clients.delete(ws);
    }
    ws.on('close', () => {
      this.clients.delete(ws);
    });
  }

  private broadcast(msg: EngineWsMessage) {
    if (this.clients.size === 0) return;
    const raw = JSON.stringify(msg);
    for (const c of Array.from(this.clients)) {
      if (c.readyState === 1) {
        try {
          c.send(raw);
        } catch {
          this.clients.delete(c);
        }
      } else {
        this.clients.delete(c);
      }
    }
  }

  private addLog(
    level: 'INFO' | 'EXEC' | 'MEV_GUARD' | 'WARN' | 'ERROR',
    category: string,
    coin: string,
    message: string,
    latencyMs = 0
  ) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      level,
      category,
      coin,
      message,
      latencyMs,
      createdAtMs: Date.now(),
    };
    this.recentLogs = [entry, ...this.recentLogs].slice(0, 120);
    this.broadcast({ type: 'log', payload: entry, ts: entry.createdAtMs });
  }

  private async postHlInfo<T>(payload: Record<string, unknown>): Promise<{ data: T; latencyMs: number }> {
    const base = HL_REST_BASE[this.config.network] || HL_REST_BASE.mainnet;
    const t0 = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${base}/info`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HL Info HTTP ${res.status}`);
      }
      const data = (await res.json()) as T;
      return { data, latencyMs: Math.round(performance.now() - t0) };
    } finally {
      clearTimeout(timer);
    }
  }

  public async bootstrapRestData() {
    try {
      type MetaResp = [
        { universe: Array<{ name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean }> },
        Array<{
          funding: string;
          openInterest: string;
          prevDayPx: string;
          dayNtlVlm: string;
          premium: string;
          oraclePx: string;
          markPx: string;
          midPx: string | null;
        }>
      ];
      const { data, latencyMs } = await this.postHlInfo<MetaResp>({ type: 'metaAndAssetCtxs' });
      this.hlRestFallbackMs = latencyMs;
      const [meta, ctxs] = data;
      const nextMarkets: HlAssetMarket[] = [];
      meta.universe.forEach((asset, index) => {
        if (asset.isDelisted) return;
        const ctx = ctxs[index];
        if (!ctx) return;
        const markPx = Number(ctx.markPx || 0);
        if (markPx <= 0) return;
        const midPx = Number(ctx.midPx || markPx);
        const oraclePx = Number(ctx.oraclePx || markPx);
        const prevDayPx = Number(ctx.prevDayPx || markPx);
        const fundingRate = Number(ctx.funding || 0);
        const openInterest = Number(ctx.openInterest || 0);
        const dayNtlVlm = Number(ctx.dayNtlVlm || 0);
        const premium = Number(ctx.premium || 0);
        const change24hPct = prevDayPx > 0 ? ((markPx - prevDayPx) / prevDayPx) * 100 : 0;
        const annualizedFundingPct = fundingRate * 24 * 365 * 100;
        const openInterestUsd = openInterest * markPx;
        const { quantScore, quantBias, quantSignals } = computeQuantConfluence({
          change24hPct,
          annualizedFundingPct,
          openInterestUsd,
          dayNtlVlm,
          markPx,
          oraclePx,
        });
        nextMarkets.push({
          index,
          coin: asset.name,
          szDecimals: asset.szDecimals,
          maxLeverage: asset.maxLeverage,
          markPx,
          midPx,
          oraclePx,
          prevDayPx,
          change24hPct,
          fundingRate,
          annualizedFundingPct,
          openInterest,
          openInterestUsd,
          dayNtlVlm,
          premium,
          quantScore,
          quantBias,
          quantSignals,
        });
      });
      nextMarkets.sort((a, b) => b.dayNtlVlm - a.dayNtlVlm);
      this.markets = nextMarkets;

      await Promise.all([
        this.hydrateCandles(this.selectedCoin, this.selectedInterval),
        this.hydrateL2Book(this.selectedCoin),
      ]);

      if (this.config.masterWalletAddress) {
        await this.refreshAccountState();
      }
      this.broadcast({ type: 'snapshot', payload: this.getSnapshot(), ts: Date.now() });
    } catch (err) {
      this.addLog(
        'WARN',
        'HL_BOOTSTRAP',
        this.selectedCoin,
        `Error hidratando mercados iniciales: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private async hydrateCandles(coin: string, interval: '1m' | '5m' | '15m' | '1h' | '4h') {
    const intervalMsMap = {
      '1m': 60_000,
      '5m': 300_000,
      '15m': 900_000,
      '1h': 3_600_000,
      '4h': 14_400_000,
    };
    const endTime = Date.now();
    const startTime = endTime - intervalMsMap[interval] * 96;
    try {
      const { data } = await this.postHlInfo<
        Array<{ t: number; T: number; s: string; i: string; o: string; c: string; h: string; l: string; v: string; n: number }>
      >({
        type: 'candleSnapshot',
        req: { coin, interval, startTime, endTime },
      });
      const parsed = (data || [])
        .map((k) => ({
          t: k.t,
          T: k.T,
          s: k.s,
          i: k.i,
          o: Number(k.o),
          c: Number(k.c),
          h: Number(k.h),
          l: Number(k.l),
          v: Number(k.v),
          n: k.n,
        }))
        .sort((a, b) => a.t - b.t);
      this.candlesByKey.set(`${coin}:${interval}`, parsed);
      this.candlesUpdatedAt.set(`${coin}:${interval}`, Date.now());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.addLog('WARN', 'HL_CANDLES', coin, `Error cargando velas (${interval}): ${msg}`);
    }
  }

  private async hydrateL2Book(coin: string) {
    try {
      const { data, latencyMs } = await this.postHlInfo<{
        levels?: [
          Array<{ px: string; sz: string; n: number }>,
          Array<{ px: string; sz: string; n: number }>
        ];
      } | null>({ type: 'l2Book', coin });
      if (!data || !Array.isArray(data.levels)) {
        const msg = `Respuesta L2 nula/inválida de Hyperliquid para ${coin}`;
        if (coin === this.selectedCoin && this.l2LastError !== msg) {
          this.l2LastError = msg;
          this.addLog('WARN', 'L2_ENGINE', coin, msg, latencyMs);
        }
        return;
      }
      const bids = (data.levels[0] || [])
        .slice(0, 12)
        .map((l) => ({
          px: Number(l.px),
          sz: Number(l.sz),
          n: l.n,
        }))
        .filter((l) => Number.isFinite(l.px) && l.px > 0 && Number.isFinite(l.sz) && l.sz > 0);
      const asks = (data.levels[1] || [])
        .slice(0, 12)
        .map((l) => ({
          px: Number(l.px),
          sz: Number(l.sz),
          n: l.n,
        }))
        .filter((l) => Number.isFinite(l.px) && l.px > 0 && Number.isFinite(l.sz) && l.sz > 0);
      if (bids.length === 0 && asks.length === 0) {
        const msg = `Libro L2 vacío (0 bids / 0 asks) en Hyperliquid para ${coin}`;
        if (coin === this.selectedCoin && this.l2LastError !== msg) {
          this.l2LastError = msg;
          this.addLog('WARN', 'L2_ENGINE', coin, msg, latencyMs);
        }
        return;
      }
      this.l2Books.set(coin, { bids, asks });
      this.l2UpdatedAtByCoin.set(coin, Date.now());
      if (coin === this.selectedCoin) {
        this.l2LastError = null;
        this.l2UpdatedAtMs = Date.now();
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const msg = `Error REST L2 (${coin}): ${raw}`;
      if (coin === this.selectedCoin && this.l2LastError !== msg) {
        this.l2LastError = msg;
        this.addLog('WARN', 'L2_ENGINE', coin, msg);
      }
    }
  }

  public async refreshAccountState() {
    const user = this.config.masterWalletAddress.trim();
    if (!user) return;
    try {
      type ClearinghouseResp = {
        marginSummary: { accountValue: string; totalMarginUsed: string; totalNtlPos: string };
        withdrawable: string;
        assetPositions: Array<{
          position: {
            coin: string;
            szi: string;
            entryPx: string | null;
            positionValue: string;
            unrealizedPnl: string;
            returnOnEquity: string;
            leverage: { value: number };
            liquidationPx: string | null;
            marginUsed: string;
            maxLeverage: number;
          };
        }>;
      };
      type RawFill = {
        coin: string;
        px: string;
        sz: string;
        side: 'B' | 'A';
        time: number;
        closedPnl: string;
        fee: string;
        oid: number;
        hash: string;
        cloid?: string;
      };
      type OpenOrderResp = Array<{ coin: string; oid: number; cloid?: string }>;

      const [ch, fillsRes, openOrdersRes] = await Promise.all([
        this.postHlInfo<ClearinghouseResp>({ type: 'clearinghouseState', user }),
        this.postHlInfo<RawFill[]>({ type: 'userFills', user }),
        this.postHlInfo<OpenOrderResp>({ type: 'openOrders', user }),
      ]);

      const nextOpenCloids = new Map<string, string[]>();
      for (const oo of openOrdersRes.data || []) {
        if (oo.cloid) {
          const arr = nextOpenCloids.get(oo.coin) || [];
          arr.push(oo.cloid);
          nextOpenCloids.set(oo.coin, arr);
        }
      }
      this.openOrderCloidsByCoin = nextOpenCloids;

      const parsedFills: HlUserFill[] = (fillsRes.data || []).slice(0, 120).map((f) => ({
        coin: f.coin,
        px: Number(f.px),
        sz: Number(f.sz),
        side: f.side,
        time: f.time,
        closedPnl: Number(f.closedPnl || 0),
        fee: Number(f.fee || 0),
        oid: f.oid,
        hash: f.hash,
        ...(f.cloid ? { cloid: f.cloid } : {}),
      }));
      this.fills = parsedFills;

      // Determine which open coins belong to TUG777 vs External
      const tugFillCoins = new Set<string>();
      for (const f of parsedFills) {
        if (isKnownTugOrder(f.cloid, f.oid)) {
          tugFillCoins.add(f.coin.toUpperCase());
        }
      }

      const positions: HlLivePosition[] = (ch.data?.assetPositions || [])
        .map((ap) => ap.position)
        .filter((p) => Math.abs(Number(p.szi)) > 0)
        .map((p) => {
          const szi = Number(p.szi);
          const coinUp = p.coin.toUpperCase();
          const cloids = nextOpenCloids.get(p.coin) || [];
          const hasTugOpenOrder = cloids.some((c) => isTugCloid(c));
          const isTugOwned =
            hasRegisteredTugPosition(coinUp) || hasTugOpenOrder || tugFillCoins.has(coinUp);
          const meta = getRegisteredTugPositionMeta(coinUp);
          return {
            coin: p.coin,
            szi,
            side: (szi >= 0 ? 'LONG' : 'SHORT') as 'LONG' | 'SHORT',
            entryPx: Number(p.entryPx || 0),
            positionValue: Number(p.positionValue || 0),
            unrealizedPnl: Number(p.unrealizedPnl || 0),
            returnOnEquity: Number(p.returnOnEquity || 0) * 100,
            leverage: p.leverage?.value ?? 1,
            liquidationPx: p.liquidationPx ? Number(p.liquidationPx) : null,
            marginUsed: Number(p.marginUsed || 0),
            maxLeverage: p.maxLeverage,
            ...(meta?.cloid ? { cloid: meta.cloid } : {}),
            isExternal: !isTugOwned,
          };
        });

      this.accountSummary = {
        accountValue: Number(ch.data?.marginSummary?.accountValue || 0),
        totalMarginUsed: Number(ch.data?.marginSummary?.totalMarginUsed || 0),
        totalNtlPos: Number(ch.data?.marginSummary?.totalNtlPos || 0),
        withdrawable: Number(ch.data?.withdrawable || 0),
        positions,
      };
    } catch {
      // ignore transient account fetch
    }
  }

  private handleWsMids(mids: Record<string, number>, ts: number) {
    this.lastWsEventAtMs = ts;
    for (const m of this.markets) {
      const nextMid = mids[m.coin];
      if (nextMid && nextMid > 0) {
        m.midPx = nextMid;
        m.markPx = nextMid;
        m.change24hPct = m.prevDayPx > 0 ? ((nextMid - m.prevDayPx) / m.prevDayPx) * 100 : m.change24hPct;
      }
    }
    // Also update unrealized PnL estimates on live positions for responsive UI
    if (this.accountSummary) {
      for (const pos of this.accountSummary.positions) {
        const px = mids[pos.coin];
        if (px && px > 0 && pos.entryPx > 0) {
          pos.unrealizedPnl = (pos.side === 'LONG' ? px - pos.entryPx : pos.entryPx - px) * Math.abs(pos.szi);
        }
      }
    }
    if (ts - this.lastMidsBroadcastAt >= 450) {
      this.lastMidsBroadcastAt = ts;
      const watchlist = parseWatchlist(this.config.watchlistCoinsCsv);
      const compact: Record<string, number> = {};
      for (const m of this.markets.slice(0, 30)) {
        compact[m.coin] = m.markPx;
      }
      for (const w of watchlist) {
        if (mids[w]) compact[w] = mids[w];
      }
      if (mids[this.selectedCoin]) compact[this.selectedCoin] = mids[this.selectedCoin];
      this.broadcast({ type: 'mids_tick', payload: compact, ts });
    }
  }

  private handleWsL2(coin: string, bids: HlL2Level[], asks: HlL2Level[], ts: number) {
    this.lastWsEventAtMs = ts;
    this.l2Books.set(coin, { bids, asks });
    this.l2UpdatedAtByCoin.set(coin, ts);
    if (coin === this.selectedCoin) {
      this.l2LastError = null;
      this.l2UpdatedAtMs = ts;
      this.broadcast({ type: 'l2_tick', payload: { coin, bids, asks }, ts });
    }
  }

  private handleWsCandle(coin: string, interval: string, candle: HlCandle, ts: number) {
    this.lastWsEventAtMs = ts;
    const key = `${coin}:${interval}`;
    const existing = this.candlesByKey.get(key) || [];
    const idx = existing.findIndex((c) => c.t === candle.t);
    let next: HlCandle[];
    if (idx >= 0) {
      next = [...existing];
      next[idx] = candle;
    } else {
      next = [...existing, candle].sort((a, b) => a.t - b.t).slice(-120);
    }
    this.candlesByKey.set(key, next);
    this.candlesUpdatedAt.set(key, ts);
    if (coin === this.selectedCoin && interval === this.selectedInterval) {
      this.broadcast({ type: 'candle_tick', payload: { coin, interval, candle }, ts });
    }
  }

  public async checkMcloudConnection() {
    if (!this.config.mcloudEnabled) {
      this.mcloudConnected = false;
      this.mcloudLastStatus = 'Desactivado por usuario';
      return null;
    }
    const res = await probeMcloudHealth(this.config.mcloudUrl);
    this.mcloudConnected = res.ok;
    this.mcloudLastStatus = `${res.ok ? 'OK' : 'OFFLINE'} · ${res.detail}`;
    return res;
  }

  public updateMcloudProbeStatus(res: { ok: boolean; detail: string }) {
    this.mcloudConnected = res.ok;
    this.mcloudLastStatus = `${res.ok ? 'OK' : 'OFFLINE'} · ${res.detail}`;
  }

  public async syncSnapshotToMcloud(overrideUrl?: string) {
    const targetUrl = overrideUrl || this.config.mcloudUrl;
    const summary: Record<string, unknown> = {
      service: 'tug777-engine',
      network: this.config.network,
      enginePaused: this.enginePaused,
      aiEnabled: this.config.aiEnabled,
      wsConnected: this.wsConnected,
      wsLatencyMs: this.wsLatencyMs,
      selectedCoin: this.selectedCoin,
      leverage: this.config.leverage ?? 10,
      scannedTokenCount: this.markets.length,
      openPositionsCount: this.accountSummary?.positions?.length ?? 0,
      accountValueUsd: this.accountSummary?.accountValue ?? 0,
      updatedAtMs: Date.now(),
    };
    const [webhookResult, kvResult] = await Promise.all([
      emitMcloudEvent('tug777_engine_sync', summary, targetUrl),
      saveMcloudKvObject('tug777', 'engine_state', summary, targetUrl),
    ]);
    const ok = webhookResult.ok || kvResult.ok;
    this.mcloudConnected = ok;
    this.mcloudLastStatus = `${ok ? 'SYNC_OK' : 'SYNC_ERR'} · wh=${webhookResult.status || 'ERR'}(${webhookResult.latencyMs}ms) · kv=${kvResult.status || 'ERR'}(${kvResult.latencyMs}ms)`;
    this.addLog(
      ok ? 'INFO' : 'WARN',
      'MCLOUD_SYNC',
      this.selectedCoin,
      `Sincronización manual a mcloud (${normalizeMcloudBaseUrl(targetUrl)}): ${this.mcloudLastStatus}`,
      Math.max(webhookResult.latencyMs, kvResult.latencyMs)
    );
    return { ok, baseUrl: normalizeMcloudBaseUrl(targetUrl), webhookResult, kvResult };
  }

  public getSnapshot(): EngineStateSnapshot {
    const watchlist = parseWatchlist(this.config.watchlistCoinsCsv);
    const counts = getRegistryCounts();
    return {
      service: 'tug777-engine',
      enginePaused: this.enginePaused,
      pauseReason: this.pauseReason,
      network: this.config.network,
      wsConnected: this.wsConnected,
      wsUrl: this.wsClient?.getWsUrl() || this.wsUrl,
      wsLatencyMs: this.wsLatencyMs,
      lastWsEventAtMs: this.lastWsEventAtMs,
      hlRestFallbackMs: this.hlRestFallbackMs,
      signerConfigured: isBackendSignerConfigured(),
      masterWalletAddress: this.config.masterWalletAddress,
      mcloudConnected: this.mcloudConnected,
      mcloudUrl: (this.config.mcloudUrl || normalizeMcloudBaseUrl()).replace(/\/api\/health\/?$/i, ''),
      mcloudLastStatus: this.mcloudLastStatus,
      streakCooldownUntilMs: this.streakCooldownUntilMs,
      scannedTokenCount: this.markets.length,
      watchlistCoins: watchlist,
      selectedCoin: this.selectedCoin,
      selectedInterval: this.selectedInterval,
      markets: this.markets.slice(0, 80),
      selectedL2Book: this.l2Books.get(this.selectedCoin) || { bids: [], asks: [] },
      l2LastError: this.l2LastError,
      l2UpdatedAtMs: this.l2UpdatedAtMs,
      selectedCandles: this.candlesByKey.get(`${this.selectedCoin}:${this.selectedInterval}`) || [],
      accountSummary: this.accountSummary,
      fills: this.fills,
      lastDecision: this.lastDecision,
      telemetry: this.telemetry,
      recentLogs: this.recentLogs.slice(0, 60),
      tugCloidsCount: counts.cloidsCount,
      tugOidsCount: counts.oidsCount,
      warcoreStatus: warcoreConnector.getStatus(),
      config: { ...this.config, aiEnabled: !this.enginePaused && this.config.aiEnabled },
      updatedAtMs: Date.now(),
    };
  }

  public setFeedSelection(coin?: string, interval?: '1m' | '5m' | '15m' | '1h' | '4h') {
    let changed = false;
    if (coin && coin.toUpperCase() !== this.selectedCoin) {
      this.selectedCoin = coin.toUpperCase();
      changed = true;
    }
    if (interval && interval !== this.selectedInterval) {
      this.selectedInterval = interval;
      changed = true;
    }
    if (changed) {
      this.wsClient?.updateFeedConfig({
        selectedCoin: this.selectedCoin,
        selectedInterval: this.selectedInterval,
        watchlistCoins: parseWatchlist(this.config.watchlistCoinsCsv),
      });
      void Promise.all([
        this.hydrateCandles(this.selectedCoin, this.selectedInterval),
        this.hydrateL2Book(this.selectedCoin),
      ]).then(() => {
        this.broadcast({ type: 'snapshot', payload: this.getSnapshot(), ts: Date.now() });
      });
    }
    return this.getSnapshot();
  }

  public updateConfig(
    patch: Partial<BotConfigData>,
    apiPrivateKey?: string,
    options?: {
      preserveRunning?: boolean;
      playbook?: StrategyPlaybookItem[];
      memories?: AiMemoryEntry[];
    }
  ) {
    if (typeof apiPrivateKey === 'string' && apiPrivateKey.trim()) {
      setBackendSignerKey(apiPrivateKey.trim());
    }
    if (Array.isArray(options?.playbook) && options.playbook.length > 0) {
      this.playbook = options.playbook;
    }
    if (Array.isArray(options?.memories)) {
      this.memories = options.memories.slice(0, 60);
    }

    const prevNet = this.config.network;
    const prevMaster = this.config.masterWalletAddress;
    const wasRunning = !this.enginePaused && this.config.aiEnabled;
    const shouldKeepRunning =
      Boolean(options?.preserveRunning) &&
      (wasRunning || (this.autoResumeInCloud && isBackendSignerConfigured() && (patch.globalBiasLock ?? this.config.globalBiasLock) !== 'PAUSA'));

    const sovereignStrict = isSovereignStrictMode();
    const rawCustomUrl = patch.customAiUrl !== undefined ? patch.customAiUrl : this.config.customAiUrl;
    const rawCustomModel = patch.customAiModel !== undefined ? patch.customAiModel : this.config.customAiModel;

    this.config = {
      ...this.config,
      ...patch,
      aiProvider: sovereignStrict ? 'custom_ai' : patch.aiProvider ?? this.config.aiProvider,
      customAiUrl: normalizeWarcoreBaseUrl(rawCustomUrl) || String(rawCustomUrl || '').trim(),
      customAiModel: resolveWarcoreModel(rawCustomModel),
      useSearchGrounding: sovereignStrict ? false : Boolean(patch.useSearchGrounding ?? this.config.useSearchGrounding),
      mcloudUrl:
        String(patch.mcloudUrl ?? this.config.mcloudUrl ?? '')
          .trim()
          .replace(/\/api\/health\/?$/i, '')
          .replace(/\/+$/, '') || normalizeMcloudBaseUrl(),
      aiEnabled: shouldKeepRunning,
    };

    warcoreConnector.configureTarget({
      baseUrl: this.config.customAiUrl,
      model: this.config.customAiModel,
    });
    void warcoreConnector.warmUp().catch(() => {});

    if (shouldKeepRunning) {
      this.enginePaused = false;
      this.autoResumeInCloud = true;
      this.pauseReason = '';
    } else {
      this.enginePaused = true;
      this.autoResumeInCloud = false;
      this.pauseReason = 'Configuración guardada: motor en PAUSA hasta activación explícita del operador.';
    }

    saveEngineDiskState({
      config: this.config,
      autoResumeInCloud: this.autoResumeInCloud,
      playbook: this.playbook,
      memories: this.memories,
    });

    const watchlist = parseWatchlist(this.config.watchlistCoinsCsv);
    this.wsClient?.updateFeedConfig({
      network: this.config.network,
      watchlistCoins: watchlist,
      userAddress: this.config.masterWalletAddress,
    });

    if (prevNet !== this.config.network || prevMaster !== this.config.masterWalletAddress) {
      void this.bootstrapRestData();
    }
    void this.checkMcloudConnection().catch(() => {});
    this.rescheduleScanLoop();
    if (!shouldKeepRunning) {
      this.addLog('INFO', 'CONFIG_SAVED', 'SYSTEM', this.pauseReason);
    }
    this.broadcast({ type: 'snapshot', payload: this.getSnapshot(), ts: Date.now() });
    return this.getSnapshot();
  }

  public controlEngine(action: 'START' | 'PAUSE' | 'ANALYZE_NOW', reason?: string) {
    if (action === 'PAUSE') {
      this.enginePaused = true;
      this.autoResumeInCloud = false;
      this.config.aiEnabled = false;
      this.pauseReason = reason || 'Motor pausado manualmente por el operador (solo lectura).';
      saveEngineDiskState({
        config: this.config,
        autoResumeInCloud: false,
        playbook: this.playbook,
        memories: this.memories,
      });
      if (this.config.mcloudEnabled) {
        void saveMcloudKvObject(
          'tug777',
          'engine_runtime_state',
          { enginePaused: true, autoResumeInCloud: false, updatedAtMs: Date.now() },
          this.config.mcloudUrl
        );
      }
      this.addLog('INFO', 'ENGINE_PAUSE', 'SYSTEM', this.pauseReason);
      this.broadcast({ type: 'snapshot', payload: this.getSnapshot(), ts: Date.now() });
      return { ok: true, snapshot: this.getSnapshot() };
    }

    if (action === 'START') {
      if (this.config.globalBiasLock === 'PAUSA') {
        this.enginePaused = true;
        this.autoResumeInCloud = false;
        this.pauseReason = 'Bloqueo Direccional Global está en PAUSA. Cámbialo a AMBOS/SOLO_LONG/SOLO_SHORT para operar.';
        return { ok: false, error: this.pauseReason, snapshot: this.getSnapshot() };
      }
      if (!isBackendSignerConfigured()) {
        this.enginePaused = true;
        this.autoResumeInCloud = false;
        this.pauseReason = 'Falta API Wallet Private Key en el servidor. Abre "Conectar API Wallet" y guarda tu clave para operar 24/7 en la nube.';
        return { ok: false, error: this.pauseReason, snapshot: this.getSnapshot() };
      }
      this.enginePaused = false;
      this.autoResumeInCloud = true;
      this.config.aiEnabled = true;
      this.pauseReason = '';
      saveEngineDiskState({
        config: this.config,
        autoResumeInCloud: true,
        playbook: this.playbook,
        memories: this.memories,
      });
      if (this.config.mcloudEnabled) {
        void saveMcloudKvObject(
          'tug777',
          'engine_runtime_state',
          {
            enginePaused: false,
            autoResumeInCloud: true,
            network: this.config.network,
            masterWalletAddress: this.config.masterWalletAddress,
            updatedAtMs: Date.now(),
          },
          this.config.mcloudUrl
        );
      }
      this.addLog(
        'EXEC',
        'ENGINE_START',
        'SYSTEM',
        `Motor 24/7 ACTIVADO EN NUBE (${this.config.network.toUpperCase()} · Signer ${
          getBackendSignerAddress()?.slice(0, 8) || 'OK'
        }) · Sigue operando aunque cierres la app`
      );
      void this.emitTelemetryEvent('engine_started', {
        network: this.config.network,
        biasLock: this.config.globalBiasLock,
        cloud247: true,
      });
      this.broadcast({ type: 'snapshot', payload: this.getSnapshot(), ts: Date.now() });
      void this.runSingleEvaluationCycle(false);
      return { ok: true, snapshot: this.getSnapshot() };
    }

    if (action === 'ANALYZE_NOW') {
      void this.runSingleEvaluationCycle(true);
      return { ok: true, snapshot: this.getSnapshot() };
    }

    return { ok: false, error: 'Acción inválida', snapshot: this.getSnapshot() };
  }

  private rescheduleScanLoop() {
    if (this.scanTimer) clearInterval(this.scanTimer);
    const intervalMs = Math.max(15_000, Math.min(300_000, (this.config.scanIntervalSec || 45) * 1000));
    this.scanTimer = setInterval(() => {
      if (!this.enginePaused && this.config.aiEnabled) {
        void this.runSingleEvaluationCycle(false);
      }
    }, intervalMs);
  }

  private async runCloudPositionManagerCycle() {
    if (
      this.posManageInFlight ||
      this.enginePaused ||
      !this.config.aiEnabled ||
      !this.config.autoManagePositions ||
      !isBackendSignerConfigured()
    ) {
      return;
    }

    const tugOpen = (this.accountSummary?.positions || []).filter((p) => !p.isExternal);
    if (tugOpen.length === 0) return;

    this.posManageInFlight = true;
    try {
      // Kill Switch Drawdown Protection in Cloud
      if (this.config.killSwitchEnabled && (this.accountSummary?.accountValue ?? 0) > 0) {
        const equity = this.accountSummary!.accountValue;
        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);
        const startMs = startOfDay.getTime();
        const realizedToday = this.fills
          .filter((f) => f.time >= startMs && Math.abs(f.closedPnl) > 0.0001)
          .reduce((sum, f) => sum + (f.closedPnl - f.fee), 0);
        const unrealizedLive = this.accountSummary!.positions.reduce((sum, p) => sum + p.unrealizedPnl, 0);
        const todayNet = realizedToday + unrealizedLive;
        const drawdownPct = todayNet < 0 ? (Math.abs(todayNet) / equity) * 100 : 0;
        const maxLoss = Math.max(0.1, this.config.dailyMaxLossPct ?? 2.5);
        if (drawdownPct >= maxLoss) {
          this.addLog(
            'WARN',
            'KILL_SWITCH',
            'SYSTEM',
            `Kill Switch nube activado (-${drawdownPct.toFixed(2)}% >= -${maxLoss}%). Cerrando posiciones TUG777.`
          );
          await this.closeAllTugPositions(false);
          this.controlEngine('PAUSE', `Kill Switch nube activado (-${drawdownPct.toFixed(2)}%).`);
          void this.emitTelemetryEvent('kill_switch_triggered', { drawdownPct, maxLoss });
          return;
        }
      }

      for (const pos of tugOpen) {
        const asset = this.markets.find((m) => m.coin === pos.coin);
        if (!asset || asset.markPx <= 0) continue;

        const c15Key = `${pos.coin}:15m`;
        const c1hKey = `${pos.coin}:1h`;
        if (!this.candlesByKey.has(c15Key)) await this.hydrateCandles(pos.coin, '15m');
        if (!this.candlesByKey.has(c1hKey)) await this.hydrateCandles(pos.coin, '1h');
        const c15 = this.candlesByKey.get(c15Key) || [];
        const c1h = this.candlesByKey.get(c1hKey) || c15;
        const book = this.l2Books.get(pos.coin) || { bids: [], asks: [] };

        const deep = evaluateUnifiedDeepSetup({
          market: asset,
          candles15m: c15,
          candles1h: c1h,
          bids: book.bids,
          asks: book.asks,
          playbook: this.playbook,
          memories: this.memories,
        });

        const prevState = this.positionPeaks.get(pos.coin) || { peakMovePct: 0, partialStage: 0 };
        const mgr = evaluateOpenPositionManagement({
          position: pos,
          deepAnalysis: deep,
          config: this.config,
          peakMovePct: prevState.peakMovePct,
          partialStage: prevState.partialStage,
        });
        this.positionPeaks.set(pos.coin, {
          peakMovePct: mgr.peakMovePct,
          partialStage: mgr.stage ?? prevState.partialStage,
        });

        if (mgr.action === 'PARTIAL_TP1' || mgr.action === 'PARTIAL_TP2') {
          const partialQty = Number((mgr.size * (mgr.closeFraction ?? 0.3)).toFixed(asset.szDecimals));
          if (partialQty <= 0) continue;
          const res = await submitReduceOnlyClose({
            network: this.config.network,
            coin: asset.coin,
            assetIndex: asset.index,
            szDecimals: asset.szDecimals,
            isBuyToClose: pos.side === 'SHORT',
            referencePx: asset.markPx,
            sizeCoins: partialQty,
            slippageBps: clampIocSlippageBps(this.config.maxSlippageBps || 120),
          });
          this.addLog(
            res.ok ? 'EXEC' : 'WARN',
            mgr.action,
            asset.coin,
            res.ok
              ? `Nube 24/7 ${mgr.action}: ${mgr.reason} · ${res.fillStatus}`
              : `Nube 24/7 ${mgr.action} falló: ${res.rejectReason}`,
            res.exchangeRttMs
          );
          if (res.ok) {
            void this.emitTelemetryEvent('cloud_partial_tp', { coin: asset.coin, action: mgr.action, qty: partialQty });
            await this.refreshAccountState();
            this.broadcast({ type: 'snapshot', payload: this.getSnapshot(), ts: Date.now() });
          }
        } else if (mgr.action !== 'HOLD') {
          const res = await submitReduceOnlyClose({
            network: this.config.network,
            coin: asset.coin,
            assetIndex: asset.index,
            szDecimals: asset.szDecimals,
            isBuyToClose: pos.side === 'SHORT',
            referencePx: asset.markPx,
            sizeCoins: mgr.size,
            slippageBps: clampIocSlippageBps(this.config.maxSlippageBps || 120),
          });
          this.addLog(
            res.ok ? 'EXEC' : 'WARN',
            mgr.action,
            asset.coin,
            res.ok
              ? `Nube 24/7 ${mgr.action}: ${mgr.reason} · ${res.fillStatus}`
              : `Nube 24/7 ${mgr.action} falló: ${res.rejectReason}`,
            res.exchangeRttMs
          );
          if (res.ok) {
            this.positionPeaks.delete(pos.coin);
            void this.emitTelemetryEvent('cloud_position_closed', { coin: asset.coin, action: mgr.action, reason: mgr.reason });
            await this.refreshAccountState();
            this.broadcast({ type: 'snapshot', payload: this.getSnapshot(), ts: Date.now() });
          }
        }
      }
    } catch (err) {
      this.addLog(
        'WARN',
        'CLOUD_POS_MGR',
        'SYSTEM',
        `Error en gestor nube 24/7: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      this.posManageInFlight = false;
    }
  }

  private recordExecutionTelemetry(params: {
    coin: string;
    side: 'LONG' | 'SHORT';
    signMs: number;
    exchangeRttMs: number;
    e2eAckMs: number;
    detectToSendMs: number;
    detectToExecMs: number;
    fillStatus: OrderFillStatus;
    filledAvgPx: number;
    rejectReason: string;
    spreadBps?: number;
    oracleDiffBps?: number;
  }) {
    const isRejected = params.fillStatus === 'REJECTED';
    if (!isRejected) {
      this.confirmTimesHistory = [...this.confirmTimesHistory.slice(-49), params.e2eAckMs];
      if (params.detectToExecMs > 0) {
        this.detectExecTimesHistory = [...this.detectExecTimesHistory.slice(-49), params.detectToExecMs];
      }
    }
    const avg =
      this.confirmTimesHistory.length > 0
        ? Math.round(this.confirmTimesHistory.reduce((a, b) => a + b, 0) / this.confirmTimesHistory.length)
        : 0;
    const min = this.confirmTimesHistory.length > 0 ? Math.min(...this.confirmTimesHistory) : 0;
    const max = this.confirmTimesHistory.length > 0 ? Math.max(...this.confirmTimesHistory) : 0;
    const avgD2E =
      this.detectExecTimesHistory.length > 0
        ? Math.round(this.detectExecTimesHistory.reduce((a, b) => a + b, 0) / this.detectExecTimesHistory.length)
        : 0;
    const maxD2E = this.detectExecTimesHistory.length > 0 ? Math.max(...this.detectExecTimesHistory) : 0;

    this.telemetry = {
      ...this.telemetry,
      activeRoute: 'TUG777-ENGINE',
      lastCoin: params.coin,
      lastSide: params.side,
      lastStatus: isRejected ? 'REJECTED' : 'CONFIRMED',
      lastFillStatus: params.fillStatus,
      lastSignMs: params.signMs,
      lastExchangeRttMs: params.exchangeRttMs,
      lastE2eConfirmMs: params.e2eAckMs,
      lastFillVerifyMs: params.fillStatus === 'FILLED' ? params.e2eAckMs : 0,
      lastDetectToSendMs: params.detectToSendMs,
      lastDetectToExecMs: params.detectToExecMs,
      lastFilledAvgPx: params.filledAvgPx,
      lastRejectReason: params.rejectReason,
      avgConfirmMs: avg,
      minConfirmMs: min,
      maxConfirmMs: max,
      avgDetectToExecMs: avgD2E,
      maxDetectToExecMs: maxD2E,
      totalConfirmed: this.telemetry.totalConfirmed + (isRejected ? 0 : 1),
      totalFilledConfirmed: this.telemetry.totalFilledConfirmed + (params.fillStatus === 'FILLED' ? 1 : 0),
      totalAckOnly: this.telemetry.totalAckOnly + (params.fillStatus === 'ACK_ONLY' ? 1 : 0),
      totalRejected: this.telemetry.totalRejected + (isRejected ? 1 : 0),
      lastSpreadBps: params.spreadBps ?? this.telemetry.lastSpreadBps,
      lastOracleDiffBps: params.oracleDiffBps ?? this.telemetry.lastOracleDiffBps,
      updatedAtMs: Date.now(),
    };
  }

  private emitTelemetryEvent(eventType: string, data: Record<string, unknown>) {
    if (!this.config.mcloudEnabled) return;
    // Strict async fire-and-forget: never await or block hot trading loop
    void emitMcloudEvent(eventType, data, this.config.mcloudUrl).catch(() => {});
  }

  public async executeManualOrder(params: {
    coin: string;
    side: 'LONG' | 'SHORT';
    notionalUsd: number;
    useAlo?: boolean;
  }) {
    const asset = this.markets.find((m) => m.coin === params.coin.toUpperCase());
    if (!asset) {
      throw new Error(`Token ${params.coin} no encontrado en mercados de Hyperliquid.`);
    }
    if (!isBackendSignerConfigured()) {
      throw new Error('Configura tu API Wallet Private Key antes de ejecutar órdenes en el engine.');
    }

    const detectedAtMs = Date.now();
    const res = await submitEntryWithNativeTpsl({
      network: this.config.network,
      coin: asset.coin,
      assetIndex: asset.index,
      szDecimals: asset.szDecimals,
      isBuy: params.side === 'LONG',
      referencePx: asset.markPx,
      desiredNotionalUsd: params.notionalUsd,
      minOrderUsdFloor: this.config.minOrderUsdFloor,
      slippageBps: clampIocSlippageBps(this.config.maxSlippageBps || 120),
      slPct: this.config.slPct || 0.85,
      tpPct: this.config.tpPct || 3.5,
      useAloEntries: typeof params.useAlo === 'boolean' ? params.useAlo : Boolean(this.config.useAloEntries),
      targetLeverage: this.config.leverage ?? 10,
      maxLeverage: asset.maxLeverage,
      strategyTag: 'MANUAL_ENGINE',
    });

    const finishedMs = Date.now();
    this.recordExecutionTelemetry({
      coin: asset.coin,
      side: params.side,
      signMs: res.signMs,
      exchangeRttMs: res.exchangeRttMs,
      e2eAckMs: res.exchangeRttMs,
      detectToSendMs: Math.max(1, finishedMs - detectedAtMs - res.exchangeRttMs),
      detectToExecMs: finishedMs - detectedAtMs,
      fillStatus: res.fillStatus,
      filledAvgPx: res.filledAvgPx,
      rejectReason: res.rejectReason,
    });

    this.addLog(
      res.ok ? 'EXEC' : 'ERROR',
      res.abortedPreSend ? 'PRE_SEND_GUARD' : 'MANUAL_ORDER',
      asset.coin,
      res.ok
        ? `Manual ${params.side} $${res.effectiveNotionalUsd} (${res.sizeStr} ${asset.coin}) · cloid ${res.entryCloid} · ${res.fillStatus} · normalTpsl ${res.scaledTpUsed ? '3-TP' : '1-TP+SL'}`
        : `Abortada/Rechazada ${params.side}: ${res.rejectReason}`,
      res.exchangeRttMs
    );

    void this.emitTelemetryEvent('manual_order', {
      coin: asset.coin,
      side: params.side,
      ok: res.ok,
      cloid: res.entryCloid,
      oid: res.oid,
      fillStatus: res.fillStatus,
      notionalUsd: res.effectiveNotionalUsd,
      rejectReason: res.rejectReason,
    });

    if (res.ok) {
      await this.refreshAccountState();
    }
    this.broadcast({ type: 'snapshot', payload: this.getSnapshot(), ts: Date.now() });
    return res;
  }

  public async closePosition(coin: string) {
    if (!this.accountSummary) {
      await this.refreshAccountState();
    }
    const pos = this.accountSummary?.positions.find((p) => p.coin.toUpperCase() === coin.toUpperCase());
    if (!pos) {
      throw new Error(`No hay posición abierta en ${coin}.`);
    }
    const asset = this.markets.find((m) => m.coin === pos.coin);
    if (!asset) {
      throw new Error(`Metadata de mercado no disponible para ${pos.coin}.`);
    }
    const res = await submitReduceOnlyClose({
      network: this.config.network,
      coin: asset.coin,
      assetIndex: asset.index,
      szDecimals: asset.szDecimals,
      isBuyToClose: pos.side === 'SHORT',
      referencePx: asset.markPx,
      sizeCoins: Math.abs(pos.szi),
      slippageBps: clampIocSlippageBps(this.config.maxSlippageBps || 120),
    });

    this.addLog(
      res.ok ? 'EXEC' : 'ERROR',
      'CLOSE_POSITION',
      asset.coin,
      res.ok
        ? `Cierre ${pos.side} ${asset.coin} (${Math.abs(pos.szi)}) · cloid ${res.cloid} · ${res.fillStatus}`
        : `Error cerrando ${asset.coin}: ${res.rejectReason}`,
      res.exchangeRttMs
    );

    void this.emitTelemetryEvent('position_closed', {
      coin: asset.coin,
      side: pos.side,
      ok: res.ok,
      cloid: res.cloid,
      oid: res.oid,
      fillStatus: res.fillStatus,
    });

    await this.refreshAccountState();
    this.broadcast({ type: 'snapshot', payload: this.getSnapshot(), ts: Date.now() });
    return res;
  }

  public async closeAllTugPositions(includeExternal = false) {
    await this.refreshAccountState();
    const positions = (this.accountSummary?.positions || []).filter(
      (p) => includeExternal || !p.isExternal
    );
    const results: Array<{ coin: string; ok: boolean; reason?: string }> = [];
    for (const pos of positions) {
      try {
        const res = await this.closePosition(pos.coin);
        results.push({ coin: pos.coin, ok: res.ok, reason: res.rejectReason });
      } catch (err) {
        results.push({ coin: pos.coin, ok: false, reason: String(err) });
      }
    }
    return results;
  }

  public async runSingleEvaluationCycle(forceAnalyzeOnly: boolean) {
    if (this.scanInFlight) return;
    if (!forceAnalyzeOnly && (this.enginePaused || !this.config.aiEnabled)) return;
    this.scanInFlight = true;

    try {
      // 1. Pre-scan ALL active markets (~179 pairs) by liquidity, quantScore & OI turnover (100% local)
      const minVolUsd = Math.max(0.5, this.config.minVolumeM || 5) * 1_000_000;
      const liquidMarkets = this.markets.filter((m) => m.dayNtlVlm >= minVolUsd);
      const rankedMarkets = [...liquidMarkets].sort((a, b) => {
        const turnA = a.openInterestUsd > 0 ? Math.min(10, a.dayNtlVlm / a.openInterestUsd) : 0;
        const turnB = b.openInterestUsd > 0 ? Math.min(10, b.dayNtlVlm / b.openInterestUsd) : 0;
        return b.quantScore + turnB - (a.quantScore + turnA);
      });

      const scanSet = new Map<string, HlAssetMarket>();
      const btcMarket = this.markets.find((m) => m.coin === 'BTC');
      if (btcMarket) scanSet.set('BTC', btcMarket);
      for (const wl of parseWatchlist(this.config.watchlistCoinsCsv)) {
        const found = liquidMarkets.find((m) => m.coin === wl);
        if (found) scanSet.set(found.coin, found);
      }
      for (const m of rankedMarkets) {
        if (scanSet.size >= 12) break;
        scanSet.set(m.coin, m);
      }
      const candidateMarkets = Array.from(scanSet.values());

      const playbook = this.playbook.length > 0 ? this.playbook : buildDefaultPlaybook();
      const memories = this.memories.slice(0, 40);

      // 2. WS-cache-first hydration (reads RAM fed by Hyperliquid WS; only REST-fetches missing/expired buffers)
      const nowHydrateMs = Date.now();
      await Promise.all(
        candidateMarkets.map(async (market) => {
          const c15Key = `${market.coin}:15m`;
          const c1hKey = `${market.coin}:1h`;
          const c15 = this.candlesByKey.get(c15Key) || [];
          const c15Age = nowHydrateMs - (this.candlesUpdatedAt.get(c15Key) || 0);
          const c1hAge = nowHydrateMs - (this.candlesUpdatedAt.get(c1hKey) || 0);
          const l2 = this.l2Books.get(market.coin);
          const l2Age = nowHydrateMs - (this.l2UpdatedAtByCoin.get(market.coin) || 0);

          const tasks: Array<Promise<void>> = [];
          if (c15.length < 25 || c15Age > 45_000) {
            tasks.push(this.hydrateCandles(market.coin, '15m'));
          }
          if (!this.candlesByKey.has(c1hKey) || c1hAge > 120_000) {
            tasks.push(this.hydrateCandles(market.coin, '1h'));
          }
          if (!l2 || l2.bids.length === 0 || l2.asks.length === 0 || l2Age > 20_000) {
            tasks.push(this.hydrateL2Book(market.coin));
          }
          if (tasks.length > 0) {
            await Promise.all(tasks);
          }
        })
      );

      // 3. Measure Detect -> Send strictly from pure local quantitative evaluation start (0 AI network latency)
      const detectOriginMs = Date.now();
      const rawAnalyses: DeepAssetAnalysis[] = [];
      for (const market of candidateMarkets) {
        const c15 = this.candlesByKey.get(`${market.coin}:15m`) || [];
        const c1h = this.candlesByKey.get(`${market.coin}:1h`) || c15;
        const book = this.l2Books.get(market.coin) || { bids: [], asks: [] };
        if (book.bids.length === 0 || book.asks.length === 0) {
          this.addLog(
            'WARN',
            'L2_ENGINE',
            market.coin,
            this.l2LastError || `Libro L2 incompleto para ${market.coin} (bids=${book.bids.length}, asks=${book.asks.length})`
          );
        }
        if (c15.length < 20) continue;
        rawAnalyses.push(
          evaluateUnifiedDeepSetup({
            market,
            candles15m: c15,
            candles1h: c1h,
            bids: book.bids,
            asks: book.asks,
            playbook,
            memories,
          })
        );
      }

      // BTC Macro Leader Alignment Guard (100% local)
      const btcDeep = rawAnalyses.find((d) => d.coin === 'BTC');
      const analyses: DeepAssetAnalysis[] = rawAnalyses.map((d) => {
        if (d.coin === 'BTC' || d.direction === 'NEUTRAL' || !btcDeep) return d;
        const btcStrongBear = btcDeep.regime === 'TRENDING_BEAR' && btcDeep.unifiedScore >= 58;
        const btcStrongBull = btcDeep.regime === 'TRENDING_BULL' && btcDeep.unifiedScore >= 58;
        const isEliteTriple = d.unifiedScore >= 76 && d.firedStrategies.length >= 3;
        if (
          ((btcStrongBear && d.direction === 'LONG') || (btcStrongBull && d.direction === 'SHORT')) &&
          !isEliteTriple
        ) {
          return {
            ...d,
            direction: 'NEUTRAL',
            unifiedScore: Math.round(d.unifiedScore * 0.72),
            confidence: Math.min(45, d.confidence),
            reasons: [...d.reasons, `Evitado: contra tendencia BTC (${btcDeep.regime})`].slice(0, 5),
          };
        }
        return d;
      });

      const tugOpenPositions = (this.accountSummary?.positions || []).filter((p) => !p.isExternal);
      const closedFromFills = this.fills
        .filter((f) => Math.abs(f.closedPnl) > 0.0001 && isKnownTugOrder(f.cloid, f.oid))
        .map((f) => ({
          coin: f.coin,
          side: f.side,
          netPnl: f.closedPnl - f.fee,
          px: f.px,
          time: f.time,
        }));

      const fillsSummary = {
        totalClosed: closedFromFills.length,
        winRatePct: 0,
        netPnlUsd: closedFromFills.reduce((s, f) => s + f.netPnl, 0),
        totalFeesUsd: this.fills.reduce((s, f) => s + f.fee, 0),
        losingCoins: [],
        winningCoins: [],
        recentClosed: closedFromFills.slice(0, 20),
      };
      const dbHistory = buildDbTradingHistorySummary({
        persistedPositions: [],
        aiMemories: memories,
        strategyPlaybook: playbook,
      });

      // 4. Local Quantitative Candidate Selection & Risk Gate (0 Gemini / 0 mcloud blocking)
      const orderedCandidates = [...analyses]
        .filter(
          (d) =>
            d.direction !== 'NEUTRAL' &&
            !d.antiChaseBlocked &&
            d.unifiedScore >= (this.config.minQuantScore || 65) &&
            !tugOpenPositions.some((p) => p.coin === d.coin && p.side === d.direction)
        )
        .sort((a, b) => b.unifiedScore - a.unifiedScore);

      let selectedCandidate: {
        deep: DeepAssetAnalysis;
        asset: HlAssetMarket;
        opt: ReturnType<typeof optimizeEntryDecision>;
        gateReason: string;
      } | null = null;
      let lastGateReject = '';

      for (const cand of orderedCandidates) {
        const asset = this.markets.find((m) => m.coin === cand.coin);
        if (!asset) continue;
        const opt = optimizeEntryDecision({
          coin: asset.coin,
          side: cand.direction as 'LONG' | 'SHORT',
          deepAnalysis: cand,
          config: this.config,
          accountSummary: this.accountSummary,
          asset,
          playbook,
          dbHistory,
          fillsSummary,
          openPositions: tugOpenPositions,
        });
        const gate = evaluateProfessionalEntryGate({
          coin: asset.coin,
          side: cand.direction as 'LONG' | 'SHORT',
          decisionConfidence: cand.confidence,
          tpPct: this.config.tpPct,
          slPct: this.config.slPct,
          deepAnalysis: cand,
          config: this.config,
          playbook,
          dbHistory,
          fillsSummary,
          memories,
          openPositions: this.accountSummary?.positions || [],
          accountSummary: this.accountSummary,
          orderUsd: opt.optimizedNotionalUsd,
          assetMaxLeverage: asset.maxLeverage,
          recentEntryZones: this.recentEntryZones,
        });
        if (gate.allowed) {
          selectedCandidate = { deep: cand, asset, opt, gateReason: gate.reason };
          break;
        }
        lastGateReject = `${asset.coin}: ${gate.reason}`;
      }

      const leaderDeep = [...analyses].sort((a, b) => b.unifiedScore - a.unifiedScore)[0];
      let brainDecision: AiBrainDecision = selectedCandidate
        ? {
            action: selectedCandidate.deep.direction as 'LONG' | 'SHORT',
            coin: selectedCandidate.asset.coin,
            confidence: selectedCandidate.deep.confidence,
            decisionBand: selectedCandidate.deep.decisionBand,
            regime: selectedCandidate.deep.regime,
            reason:
              selectedCandidate.deep.reasons.slice(0, 2).join(' · ') ||
              selectedCandidate.gateReason,
            tpPct: selectedCandidate.opt.tpPct,
            slPct: selectedCandidate.opt.slPct,
            tp1Pct: selectedCandidate.opt.tp1Pct,
            tp2Pct: selectedCandidate.opt.tp2Pct,
            tp3Pct: selectedCandidate.opt.tp3Pct,
            strategiesUsed: selectedCandidate.deep.firedStrategies,
            modelUsed: 'TUG777 10-Motores Local [0ms IA]',
            optimizerNotes: selectedCandidate.opt.optimizerSummary,
            optimizedNotionalUsd: selectedCandidate.opt.optimizedNotionalUsd,
          }
        : {
            action: 'HOLD',
            coin: 'NONE',
            confidence: leaderDeep?.unifiedScore ?? 42,
            decisionBand: leaderDeep?.decisionBand,
            regime: leaderDeep?.regime || 'Monitoreo Local 10-Motores',
            reason:
              lastGateReject ||
              `Escaneo local (${this.markets.length} mercados, top ${candidateMarkets.length}): esperando confluencia >= ${this.config.minQuantScore || 65} pts.`,
            tpPct: this.config.tpPct,
            slPct: this.config.slPct,
            modelUsed: 'TUG777 10-Motores Local [0ms IA]',
            strategiesUsed: leaderDeep?.firedStrategies || [],
          };

      // 4.5 Sovereign WarCore Inference (Non-blocking <=700ms timeout, coalesced, circuit-breaker, ZERO Gemini)
      const targetForWarcore = selectedCandidate?.deep || leaderDeep;
      const warcoreTargetUrl = normalizeWarcoreBaseUrl(this.config.customAiUrl);
      if (this.config.mode !== 'strategy' && targetForWarcore && (warcoreTargetUrl || forceAnalyzeOnly)) {
        const wcAsset = this.markets.find((m) => m.coin === targetForWarcore.coin);
        const wcCandles = this.candlesByKey.get(`${targetForWarcore.coin}:15m`) || [];
        const wcPos = tugOpenPositions.find((p) => p.coin === targetForWarcore.coin) || null;
        const volOiRatio =
          wcAsset && wcAsset.openInterestUsd > 0 ? wcAsset.dayNtlVlm / wcAsset.openInterestUsd : 0;

        const compactPayload = buildCompactWarcorePayload({
          coin: targetForWarcore.coin,
          timeframe: this.selectedInterval,
          unifiedGuide: this.config.customSystemPrompt,
          deepAnalysis: targetForWarcore,
          fundingAprPct: wcAsset?.annualizedFundingPct || 0,
          volOiRatio,
          position: wcPos,
          candles: wcCandles,
        });

        const wcRes = await warcoreConnector.inferPairSignal({
          coin: targetForWarcore.coin,
          payload: compactPayload,
          baseUrlOverride: this.config.customAiUrl,
          modelOverride: this.config.customAiModel,
          timeoutMs: 700,
        });

        if (wcRes.ok) {
          if (wcRes.action === 'HOLD' && selectedCandidate) {
            this.addLog(
              'INFO',
              'WARCORE_VETO',
              selectedCandidate.asset.coin,
              `${wcRes.modelUsed} (${wcRes.latencyMs}ms): HOLD -> ${wcRes.reason}`,
              wcRes.latencyMs
            );
            selectedCandidate = null;
            brainDecision = {
              ...brainDecision,
              action: 'HOLD',
              coin: 'NONE',
              confidence: wcRes.confidence,
              reason: `${wcRes.modelUsed} (${wcRes.latencyMs}ms): ${wcRes.reason}`,
              modelUsed: wcRes.modelUsed,
            };
          } else if (
            (wcRes.action === 'LONG' || wcRes.action === 'SHORT') &&
            selectedCandidate &&
            wcRes.action === selectedCandidate.deep.direction
          ) {
            brainDecision = {
              ...brainDecision,
              confidence: Math.round((brainDecision.confidence + wcRes.confidence) / 2),
              reason: `${wcRes.modelUsed} (${wcRes.latencyMs}ms) + Local: ${wcRes.reason}`,
              modelUsed: `${wcRes.modelUsed} + 10-Estrategias`,
            };
          } else if (forceAnalyzeOnly) {
            brainDecision = {
              ...brainDecision,
              action: wcRes.action,
              coin: wcRes.action === 'HOLD' ? 'NONE' : targetForWarcore.coin,
              confidence: wcRes.confidence,
              reason: `${wcRes.modelUsed} (${wcRes.latencyMs}ms): ${wcRes.reason}`,
              modelUsed: wcRes.modelUsed,
            };
          }
        } else if (wcRes.error || wcRes.circuitOpen || wcRes.coalesced) {
          // Safe fallback: keep deterministic 10-strategy local decision without halting ticks
          this.addLog(
            'WARN',
            'WARCORE_FALLBACK',
            targetForWarcore.coin,
            `${wcRes.reason} (Fallback Motor Local activo)`,
            wcRes.latencyMs
          );
          brainDecision = {
            ...brainDecision,
            modelUsed: `${brainDecision.modelUsed} [WarCore Fallback]`,
          };
        }
      }

      this.lastDecision = brainDecision;

      // Never execute real entries if paused, analyze-only, or lacking signer
      if (forceAnalyzeOnly || this.enginePaused || !this.config.aiEnabled || !isBackendSignerConfigured()) {
        return;
      }

      if (!selectedCandidate) {
        if (lastGateReject) {
          this.addLog('MEV_GUARD', 'ENTRY_GATE', leaderDeep?.coin || 'SCAN', lastGateReject);
        }
        return;
      }

      if (tugOpenPositions.length >= (this.config.maxOpenPositions || 2)) {
        this.addLog(
          'INFO',
          'SLOT_CAP',
          selectedCandidate.asset.coin,
          `Máximo de posiciones TUG777 alcanzado (${tugOpenPositions.length}/${this.config.maxOpenPositions}).`
        );
        return;
      }

      // 5. Local Escudo MEV L2 Pre-Check (100% local, zero external RPC latency)
      const book = this.l2Books.get(selectedCandidate.asset.coin) || { bids: [], asks: [] };
      const mev = evaluateMevShield({
        enabled: this.config.mevShieldEnabled !== false,
        side: selectedCandidate.deep.direction as 'LONG' | 'SHORT',
        executionRoute: 'TUG777-ENGINE',
        markPx: selectedCandidate.asset.markPx,
        oraclePx: selectedCandidate.asset.oraclePx,
        bids: book.bids,
        asks: book.asks,
        notionalUsd: selectedCandidate.opt.optimizedNotionalUsd,
        maxSlippageBps: this.config.maxSlippageBps || 15,
        maxOracleDeviationBps: this.config.maxOracleDeviationBps || 35,
      });

      this.telemetry = {
        ...this.telemetry,
        totalMevEvaluated: this.telemetry.totalMevEvaluated + 1,
        lastSpreadBps: mev.spreadBps,
        lastOracleDiffBps: mev.oracleDiffBps,
        lastDirectionalDepthUsd: mev.directionalDepthUsd,
        lastMevReason: mev.reason,
        updatedAtMs: Date.now(),
      };

      if (!mev.passed) {
        this.telemetry.totalBlockedByMev += 1;
        this.addLog('MEV_GUARD', 'MEV_BLOCKED', selectedCandidate.asset.coin, mev.reason);
        void this.emitTelemetryEvent('signal_blocked', {
          coin: selectedCandidate.asset.coin,
          side: selectedCandidate.deep.direction,
          reason: mev.reason,
        });
        return;
      }

      // 6. Direct Local Dispatch to Hyperliquid Mainnet (<1.5s D->E)
      const sendStartedMs = Date.now();
      const detectToSendMs = Math.max(1, sendStartedMs - detectOriginMs);

      const execRes = await submitEntryWithNativeTpsl({
        network: this.config.network,
        coin: selectedCandidate.asset.coin,
        assetIndex: selectedCandidate.asset.index,
        szDecimals: selectedCandidate.asset.szDecimals,
        isBuy: selectedCandidate.deep.direction === 'LONG',
        referencePx: selectedCandidate.asset.markPx,
        desiredNotionalUsd: selectedCandidate.opt.optimizedNotionalUsd,
        minOrderUsdFloor: this.config.minOrderUsdFloor,
        slippageBps: clampIocSlippageBps(this.config.maxSlippageBps || 120),
        slPct: selectedCandidate.opt.slPct,
        tpPct: selectedCandidate.opt.tpPct,
        tp1Pct: selectedCandidate.opt.tp1Pct,
        tp2Pct: selectedCandidate.opt.tp2Pct,
        useAloEntries: Boolean(this.config.useAloEntries),
        targetLeverage: this.config.leverage ?? 10,
        maxLeverage: selectedCandidate.asset.maxLeverage,
        strategyTag: selectedCandidate.deep.firedStrategies.join('+'),
        strategies: selectedCandidate.deep.firedStrategies,
      });

      const finishedMs = Date.now();
      this.recordExecutionTelemetry({
        coin: selectedCandidate.asset.coin,
        side: selectedCandidate.deep.direction as 'LONG' | 'SHORT',
        signMs: execRes.signMs,
        exchangeRttMs: execRes.exchangeRttMs,
        e2eAckMs: execRes.exchangeRttMs,
        detectToSendMs,
        detectToExecMs: Math.max(detectToSendMs, finishedMs - detectOriginMs),
        fillStatus: execRes.fillStatus,
        filledAvgPx: execRes.filledAvgPx,
        rejectReason: execRes.rejectReason,
        spreadBps: mev.spreadBps,
        oracleDiffBps: mev.oracleDiffBps,
      });

      if (execRes.ok) {
        this.recentEntryZones = [
          { coin: selectedCandidate.asset.coin, px: selectedCandidate.asset.markPx, ts: finishedMs },
          ...this.recentEntryZones,
        ].slice(0, 20);
        this.addLog(
          'EXEC',
          'AUTO_ENTRY_TPSL',
          selectedCandidate.asset.coin,
          `Auto ${selectedCandidate.deep.direction} $${execRes.effectiveNotionalUsd} (D→E ${detectToSendMs}ms) · cloid ${execRes.entryCloid} · normalTpsl (${execRes.scaledTpUsed ? '3-TP' : '1-TP+SL'}) · ${execRes.fillStatus}`,
          execRes.exchangeRttMs
        );
        await this.refreshAccountState();
      } else {
        this.addLog(
          'WARN',
          execRes.abortedPreSend ? 'PRE_SEND_ABORT' : 'EXEC_REJECTED',
          selectedCandidate.asset.coin,
          execRes.rejectReason,
          execRes.exchangeRttMs
        );
      }

      // Non-blocking mcloud telemetry persistence
      void this.emitTelemetryEvent('order_executed', {
        coin: selectedCandidate.asset.coin,
        side: selectedCandidate.deep.direction,
        ok: execRes.ok,
        abortedPreSend: execRes.abortedPreSend,
        cloid: execRes.entryCloid,
        oid: execRes.oid,
        fillStatus: execRes.fillStatus,
        notionalUsd: execRes.effectiveNotionalUsd,
        detectToSendMs,
        scaledTpUsed: execRes.scaledTpUsed,
        rejectReason: execRes.rejectReason,
      });
    } finally {
      this.scanInFlight = false;
      this.broadcast({ type: 'snapshot', payload: this.getSnapshot(), ts: Date.now() });
    }
  }
}

export const engineRuntime = new Tug777EngineRuntime();
