import React, { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  BrainCircuit,
  Check,
  CheckCircle2,
  KeyRound,
  Layers,
  LogIn,
  LogOut,
  Mic,
  MicOff,
  Play,
  PlugZap,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Sliders,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { buildBackendApiUrl, testMcloudConnection } from '../services/hyperliquidClient';
import { DEFAULT_STRATEGY_PLAYBOOK, getStrategySampleStatus } from '../services/strategyEngine';
import type { BiasLockMode, BotConfigData, StrategyPlaybookItem, TradingMode } from '../types/trading';
import { formatSignedUsd } from '../utils/formatters';
import { soundEngine } from '../utils/soundEngine';
import { voiceEngine } from '../utils/voiceEngine';
import { PWAInstallButton } from './PWAInstallButton';

interface AiPreset {
  id: string;
  label: string;
  provider: 'gemini' | 'custom_ai';
  url: string;
  model: string;
  geminiModel?: string;
  deepThinking: boolean;
  hint: string;
}

interface FreeGeminiModelInfo {
  id: string;
  label: string;
  tier: 'FREE';
  apiMethod: 'generateContent' | 'decisions.create';
  supportsSearchGrounding: boolean;
  description: string;
  discoveredInApi?: boolean;
}

interface FreeGeminiModelTestResult {
  id: string;
  label: string;
  apiMethod: 'generateContent' | 'decisions.create';
  ok: boolean;
  statusCode: number;
  latencyMs: number;
  detail: string;
}

const STANDARD_COMPATIBLE_PRESETS: AiPreset[] = [
  {
    id: 'warcore_sentinel',
    label: 'WarCore Sentinel v1',
    provider: 'custom_ai',
    url: 'http://127.0.0.1:3010/v1',
    model: 'warcore-sentinel-v1',
    deepThinking: false,
    hint: 'Soberano · Baja Latencia',
  },
  {
    id: 'warcore_sovereign',
    label: 'WarCore Sovereign v1',
    provider: 'custom_ai',
    url: 'http://127.0.0.1:3010/v1',
    model: 'warcore-sovereign-v1',
    deepThinking: false,
    hint: 'Soberano · Confluencia Alta',
  },
  {
    id: 'warcore_tactical',
    label: 'WarCore Tactical v1',
    provider: 'custom_ai',
    url: 'http://127.0.0.1:3010/v1',
    model: 'warcore-tactical-v1',
    deepThinking: false,
    hint: 'Soberano · Scalping L1',
  },
  {
    id: 'gemini_auto',
    label: 'Gemini Auto',
    provider: 'gemini',
    url: '',
    model: 'auto',
    geminiModel: 'auto',
    deepThinking: false,
    hint: 'Gratis · Auto-optimizado',
  },
  {
    id: 'gemini_35_lite',
    label: 'Gemini 3.5 Flash-Lite',
    provider: 'gemini',
    url: '',
    model: 'gemini-3.5-flash-lite',
    geminiModel: 'gemini-3.5-flash-lite',
    deepThinking: false,
    hint: 'Gratis · Veloz',
  },
  {
    id: 'gemini_4_hydrogen',
    label: 'Gemini 4 Hydrogen',
    provider: 'gemini',
    url: '',
    model: 'gemini-4-hydrogen',
    geminiModel: 'gemini-4-hydrogen',
    deepThinking: true,
    hint: 'Gratis · Deep Thinking',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek V3',
    provider: 'custom_ai',
    url: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    deepThinking: false,
    hint: 'OpenAI v1 compatible',
  },
  {
    id: 'openai',
    label: 'OpenAI GPT-4o-mini',
    provider: 'custom_ai',
    url: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    deepThinking: false,
    hint: 'Estándar OpenAI',
  },
  {
    id: 'groq',
    label: 'Groq Llama 3.3 70B',
    provider: 'custom_ai',
    url: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    deepThinking: false,
    hint: 'Baja latencia',
  },
  {
    id: 'ollama',
    label: 'Ollama Local / mcloud',
    provider: 'custom_ai',
    url: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:14b',
    deepThinking: false,
    hint: 'Modelo propio',
  },
];

interface SettingsViewProps {
  config: BotConfigData;
  user: User | null;
  inIframe: boolean;
  oauthLoading: boolean;
  apiConnected: boolean;
  savingConfig: boolean;
  configSavedOk: boolean;
  voiceNarratorEnabled: boolean;
  listeningVoice: boolean;
  playbook: StrategyPlaybookItem[];
  isInstallable: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  onUpdateConfigPatch: (patch: Partial<BotConfigData>) => Promise<void> | void;
  onSaveFullConfig: () => Promise<void> | void;
  onToggleVoiceNarrator: () => void;
  onToggleVoiceMic: () => void;
  onSignInOAuth: (forceRedirect?: boolean) => Promise<void> | void;
  onSignOutOAuth: () => Promise<void> | void;
  onOpenApiModal: () => void;
  onOpenParamsModal: () => void;
  onAuditMevFilters: () => Promise<void> | void;
  onTriggerPwaInstall: () => Promise<boolean>;
  onUpdateStrategy: (strategyId: string, patch: { enabled?: boolean; weight?: number }) => void;
  onAutoCalibrateStrategies: () => void;
  onResetStrategyWeights: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  config,
  user,
  inIframe,
  oauthLoading,
  apiConnected,
  savingConfig,
  configSavedOk,
  voiceNarratorEnabled,
  listeningVoice,
  playbook,
  isInstallable,
  isInstalled,
  isIOS,
  onUpdateConfigPatch,
  onSaveFullConfig,
  onToggleVoiceNarrator,
  onToggleVoiceMic,
  onSignInOAuth,
  onSignOutOAuth,
  onOpenApiModal,
  onOpenParamsModal,
  onAuditMevFilters,
  onTriggerPwaInstall,
  onUpdateStrategy,
  onAutoCalibrateStrategies,
  onResetStrategyWeights,
}) => {
  const [aiProvider, setAiProvider] = useState<'gemini' | 'custom_ai'>(config.aiProvider);
  const [geminiModel, setGeminiModel] = useState<string>(config.geminiModel || 'auto');
  const [customAiUrl, setCustomAiUrl] = useState(config.customAiUrl);
  const [customAiModel, setCustomAiModel] = useState(config.customAiModel);
  const [customSystemPrompt, setCustomSystemPrompt] = useState(config.customSystemPrompt);
  const [scanIntervalSec, setScanIntervalSec] = useState(String(config.scanIntervalSec));
  const [minConfidence, setMinConfidence] = useState(String(config.minConfidence));
  const [minQuantScore, setMinQuantScore] = useState(String(config.minQuantScore));
  const [minVolumeM, setMinVolumeM] = useState(String(config.minVolumeM));
  const [tpPct, setTpPct] = useState(String(config.tpPct));
  const [slPct, setSlPct] = useState(String(config.slPct));
  const [useDeepThinking, setUseDeepThinking] = useState(config.useDeepThinking);
  const [useSearchGrounding, setUseSearchGrounding] = useState(config.useSearchGrounding);
  const [sizingMode, setSizingMode] = useState<'equity_pct' | 'fixed_usd'>(config.sizingMode || 'equity_pct');
  const [capitalPctPerTrade, setCapitalPctPerTrade] = useState(String(config.capitalPctPerTrade || 15));
  const [maxOpenPositions, setMaxOpenPositions] = useState(String(config.maxOpenPositions || 2));
  const [leverage, setLeverage] = useState(String(config.leverage ?? 10));
  const [riskPerTradePct, setRiskPerTradePct] = useState(String(config.riskPerTradePct ?? 0.35));
  const [dailyMaxLossPct, setDailyMaxLossPct] = useState(String(config.dailyMaxLossPct ?? 2.5));
  const [trailingStopEnabled, setTrailingStopEnabled] = useState(config.trailingStopEnabled !== false);
  const [autoManagePositions, setAutoManagePositions] = useState(config.autoManagePositions !== false);
  const [pairBiasLocksJson, setPairBiasLocksJson] = useState<string>(config.pairBiasLocksJson || '{}');
  const [useAloEntries, setUseAloEntries] = useState<boolean>(Boolean(config.useAloEntries));
  const [minOrderUsdFloor, setMinOrderUsdFloor] = useState<string>(String(config.minOrderUsdFloor ?? 12));
  const [streakCooldownHours, setStreakCooldownHours] = useState<string>(String(config.streakCooldownHours ?? 3));
  const [watchlistCoinsCsv, setWatchlistCoinsCsv] = useState<string>(config.watchlistCoinsCsv || 'BTC,ETH,SOL,HYPE');
  const [mcloudEnabled, setMcloudEnabled] = useState<boolean>(config.mcloudEnabled !== false);
  const [mcloudUrl, setMcloudUrl] = useState<string>(
    config.mcloudUrl || 'https://mcloud-1036926196544.us-east1.run.app'
  );
  const [voiceCustomLine, setVoiceCustomLine] = useState(
    '¡Say hello to my little friend! Oye socio, en este mercado primero agarras la plata, después el poder.'
  );

  const [mcloudTesting, setMcloudTesting] = useState(false);
  const [mcloudTestResult, setMcloudTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [healthTesting, setHealthTesting] = useState(false);
  const [healthStatus, setHealthStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [presetNotice, setPresetNotice] = useState<string>('');

  const [freeModels, setFreeModels] = useState<FreeGeminiModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsMeta, setModelsMeta] = useState<{
    apiConfigured: boolean;
    keyPoolCount: number;
    discoveredCount: number;
    error?: string;
  } | null>(null);
  const [benchmarkRunning, setBenchmarkRunning] = useState(false);
  const [benchmarkData, setBenchmarkData] = useState<{
    testedAt: number;
    results: FreeGeminiModelTestResult[];
    fastestWorkingModel: string | null;
    workingCount: number;
  } | null>(null);
  const [benchmarkError, setBenchmarkError] = useState<string>('');

  useEffect(() => {
    setAiProvider(config.aiProvider);
    setGeminiModel(config.geminiModel || 'auto');
    setCustomAiUrl(config.customAiUrl);
    setCustomAiModel(config.customAiModel);
    setCustomSystemPrompt(config.customSystemPrompt);
    setScanIntervalSec(String(config.scanIntervalSec));
    setMinConfidence(String(config.minConfidence));
    setMinQuantScore(String(config.minQuantScore));
    setMinVolumeM(String(config.minVolumeM));
    setTpPct(String(config.tpPct));
    setSlPct(String(config.slPct));
    setUseDeepThinking(config.useDeepThinking);
    setUseSearchGrounding(config.useSearchGrounding);
    setSizingMode(config.sizingMode || 'equity_pct');
    setCapitalPctPerTrade(String(config.capitalPctPerTrade || 15));
    setMaxOpenPositions(String(config.maxOpenPositions || 2));
    setLeverage(String(config.leverage ?? 10));
    setRiskPerTradePct(String(config.riskPerTradePct ?? 0.35));
    setDailyMaxLossPct(String(config.dailyMaxLossPct ?? 2.5));
    setTrailingStopEnabled(config.trailingStopEnabled !== false);
    setAutoManagePositions(config.autoManagePositions !== false);
    setPairBiasLocksJson(config.pairBiasLocksJson || '{}');
    setUseAloEntries(Boolean(config.useAloEntries));
    setMinOrderUsdFloor(String(config.minOrderUsdFloor ?? 12));
    setStreakCooldownHours(String(config.streakCooldownHours ?? 3));
    setWatchlistCoinsCsv(config.watchlistCoinsCsv || 'BTC,ETH,SOL,HYPE');
    setMcloudEnabled(config.mcloudEnabled !== false);
    setMcloudUrl(config.mcloudUrl || 'https://mcloud-1036926196544.us-east1.run.app');
  }, [config]);

  const loadFreeGeminiCatalog = useCallback(async () => {
    setModelsLoading(true);
    try {
      const url = buildBackendApiUrl('/api/ai/models');
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      const raw = await res.text();
      if (!raw.trim() || raw.trim().startsWith('<')) {
        throw new Error(`HTTP ${res.status} (HTML en lugar de JSON)`);
      }
      const data = JSON.parse(raw) as {
        models: FreeGeminiModelInfo[];
        apiConfigured: boolean;
        keyPoolCount?: number;
        discoveredCount: number;
        listError?: string;
      };
      const rawModels = Array.isArray(data.models) ? data.models : [];
      const uniqueModels = Array.from(
        new Map(rawModels.filter((m) => m && m.id).map((m) => [m.id, m])).values()
      );
      setFreeModels(uniqueModels);
      setModelsMeta({
        apiConfigured: Boolean(data.apiConfigured),
        keyPoolCount: Number(data.keyPoolCount ?? (data.apiConfigured ? 1 : 0)),
        discoveredCount: Number(data.discoveredCount || 0),
        error: data.listError,
      });
    } catch (err) {
      setModelsMeta({
        apiConfigured: false,
        keyPoolCount: 0,
        discoveredCount: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (aiProvider === 'gemini' && freeModels.length === 0 && !modelsLoading) {
      void loadFreeGeminiCatalog();
    }
  }, [aiProvider, freeModels.length, modelsLoading, loadFreeGeminiCatalog]);

  const rawPlaybook: StrategyPlaybookItem[] =
    playbook.length > 0
      ? playbook
      : DEFAULT_STRATEGY_PLAYBOOK.map((d) => ({
          ...d,
          ownerId: 'local',
          wins: 0,
          losses: 0,
          totalPnlUsd: 0,
          updatedAtMs: Date.now(),
        }));
  const effectivePlaybook: StrategyPlaybookItem[] = Array.from(
    new Map(rawPlaybook.map((item, idx) => [item.strategyId || `strategy-${idx}`, item])).values()
  );

  const normalizeMcloudInput = (raw: string) =>
    raw
      .trim()
      .replace(/\/api\/health\/?$/i, '')
      .replace(/\/api\/tug777\/(infer|context)\/?$/i, '')
      .replace(/\/+$/, '') || 'https://mcloud-1036926196544.us-east1.run.app';

  const testBackendHealth = async () => {
    soundEngine.click();
    setHealthTesting(true);
    setHealthStatus(null);
    const target = buildBackendApiUrl('/api/health');
    const t0 = performance.now();
    try {
      const res = await fetch(target, { headers: { Accept: 'application/json' } });
      const raw = await res.text();
      if (!raw.trim() || raw.trim().startsWith('<')) {
        setHealthStatus({ ok: false, text: `HTTP ${res.status} (HTML en lugar de JSON).` });
        return;
      }
      const json = JSON.parse(raw) as {
        status?: string;
        sovereignMode?: string;
        wsConnected?: boolean;
        wsLatencyMs?: number;
        warcore?: {
          configured?: boolean;
          connected?: boolean;
          model?: string;
          lastLatencyMs?: number;
          circuitOpen?: boolean;
        };
      };
      const ms = Math.round(performance.now() - t0);
      if (res.ok && json.status === 'ok') {
        const wc = json.warcore;
        const wcLabel = wc?.configured
          ? wc.circuitOpen
            ? 'CIRCUIT_OPEN (Fallback Local)'
            : wc.connected
            ? `OK (${wc.lastLatencyMs || 0}ms · ${wc.model})`
            : `En espera (${wc.model})`
          : 'Motor Local 10-Estrategias';
        setHealthStatus({
          ok: true,
          text: `Motor OK (${ms} ms) · Modo: ${json.sovereignMode || 'STRICT'} · HL WS: ${
            json.wsConnected ? `Conectado (${json.wsLatencyMs || 0}ms)` : 'Reconectando'
          } · WarCore: ${wcLabel}`,
        });
      } else {
        setHealthStatus({ ok: false, text: `HTTP ${res.status} en ${ms} ms.` });
      }
    } catch (err) {
      setHealthStatus({
        ok: false,
        text: `No se pudo conectar con ${target}: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setHealthTesting(false);
    }
  };

  const runMcloudDiagnostic = async () => {
    soundEngine.click();
    setMcloudTesting(true);
    setMcloudTestResult(null);
    const cleaned = normalizeMcloudInput(mcloudUrl);
    setMcloudUrl(cleaned);
    try {
      const res = await testMcloudConnection(cleaned);
      setMcloudTestResult({
        ok: res.ok,
        text: `${res.ok ? 'Montana Cloud OK' : 'Montana Cloud respondió con aviso'} · ${res.detail}`,
      });
    } catch (err) {
      setMcloudTestResult({
        ok: false,
        text: `Error probando mcloud: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setMcloudTesting(false);
    }
  };

  const runFreeGeminiBenchmark = async (targetIds?: string[]) => {
    soundEngine.click();
    setBenchmarkRunning(true);
    setBenchmarkError('');
    try {
      const url = buildBackendApiUrl('/api/ai/test-models');
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(targetIds ? { models: targetIds } : {}),
      });
      const raw = await res.text();
      if (!raw.trim() || raw.trim().startsWith('<')) {
        throw new Error(`HTTP ${res.status} (HTML en lugar de JSON)`);
      }
      const data = JSON.parse(raw) as {
        testedAt: number;
        results: FreeGeminiModelTestResult[];
        fastestWorkingModel: string | null;
        workingCount: number;
        error?: string;
      };
      if (!res.ok || data.error) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setBenchmarkData({
        testedAt: data.testedAt,
        results: Array.isArray(data.results) ? data.results : [],
        fastestWorkingModel: data.fastestWorkingModel ?? null,
        workingCount: Number(data.workingCount || 0),
      });
      if (data.fastestWorkingModel) {
        setPresetNotice(`Benchmark real listo: más rápido ${data.fastestWorkingModel}.`);
      }
    } catch (err) {
      setBenchmarkError(err instanceof Error ? err.message : String(err));
    } finally {
      setBenchmarkRunning(false);
    }
  };

  const applyAiPreset = (preset: AiPreset) => {
    soundEngine.click();
    setAiProvider(preset.provider);
    if (preset.provider === 'gemini') {
      setGeminiModel(preset.geminiModel || preset.model || 'auto');
    } else {
      setCustomAiUrl(preset.url);
      setCustomAiModel(preset.model);
    }
    setUseDeepThinking(preset.deepThinking);
    setPresetNotice(
      `Modelo preparado: ${preset.label}. Presiona "Aplicar y Sincronizar Módulo" para activarlo en toda la app.`
    );
  };

  const applyQuantitativeCalibration = () => {
    soundEngine.tradeExecuted();
    setSlPct('0.85');
    setTpPct('3.5');
    setScanIntervalSec('45');
    setMinConfidence('65');
    setMinQuantScore('65');
    setMinVolumeM('5');
    setSizingMode('equity_pct');
    setCapitalPctPerTrade('15');
    setMaxOpenPositions('2');
    setLeverage('10');
    setRiskPerTradePct('0.35');
    setDailyMaxLossPct('2.5');
    setMinOrderUsdFloor('12');
    setStreakCooldownHours('3');
    setAutoManagePositions(true);
    setTrailingStopEnabled(true);
    setUseDeepThinking(false);
    setUseSearchGrounding(false);
    if (!customSystemPrompt.trim() || customSystemPrompt.includes('0.10%')) {
      setCustomSystemPrompt(
        'Sigue estrictamente la Guía Cuantitativa TUG777: Riesgo 0.35%/trade, Kill Switch 2.5%/día, máx 2 posiciones, SL 0.85% / TP1 30% / TP2 30% / TP3 3.5%, BE +0.15%, Trailing, Caza-Barridas reales y Anti-Trampas.'
      );
    }
    voiceEngine.speak('¡Calibración cuantitativa aplicada, socio! Riesgo al punto treinta y cinco por ciento y sangre fría.', true);
    setPresetNotice('Calibración Cuantitativa lista. Guarda para sincronizar en toda la app.');
  };

  const handleApplyAndSyncModule = async (e: React.FormEvent) => {
    e.preventDefault();
    soundEngine.tradeExecuted();
    await onUpdateConfigPatch({
      aiProvider,
      geminiModel: geminiModel.trim() || 'auto',
      customAiUrl: customAiUrl.trim(),
      customAiModel: customAiModel.trim(),
      customSystemPrompt: customSystemPrompt.trim(),
      scanIntervalSec: Math.max(15, Math.min(3600, Number(scanIntervalSec || 45))),
      minConfidence: Math.max(35, Math.min(99, Number(minConfidence || 65))),
      minQuantScore: Math.max(20, Math.min(95, Number(minQuantScore || 65))),
      minVolumeM: Math.max(0.1, Math.min(500, Number(minVolumeM || 5))),
      tpPct: Math.max(0.2, Math.min(200, Number(tpPct || 3.5))),
      slPct: Math.max(0.05, Math.min(50, Number(slPct || 0.85))),
      useDeepThinking,
      useSearchGrounding,
      sizingMode,
      capitalPctPerTrade: Math.max(1, Math.min(100, Number(capitalPctPerTrade || 15))),
      maxOpenPositions: Math.max(1, Math.min(20, Math.round(Number(maxOpenPositions || 2)))),
      leverage: Math.max(1, Math.min(50, Math.round(Number(leverage || 10)))),
      riskPerTradePct: Math.max(0.05, Math.min(25.0, Number(riskPerTradePct || 0.35))),
      dailyMaxLossPct: Math.max(0.1, Math.min(100.0, Number(dailyMaxLossPct || 2.5))),
      trailingStopEnabled,
      autoManagePositions,
      pairBiasLocksJson: pairBiasLocksJson.trim() || '{}',
      useAloEntries,
      minOrderUsdFloor: Math.max(0, Math.min(1000, Number(minOrderUsdFloor || 0))),
      streakCooldownHours: Math.max(0.5, Math.min(72, Number(streakCooldownHours || 3))),
      watchlistCoinsCsv: watchlistCoinsCsv.trim().toUpperCase() || 'BTC,ETH,SOL,HYPE',
      mcloudEnabled,
      mcloudUrl: normalizeMcloudInput(mcloudUrl),
    });
    voiceEngine.speakMontana('SAVED_LOCAL', true);
    setPresetNotice('Configuración sincronizada en tiempo real con todas las pestañas y el motor.');
  };

  return (
    <form onSubmit={(e) => void handleApplyAndSyncModule(e)} className="space-y-6">
      {/* Header Bar */}
      <section className="bg-[#0F131A] border border-slate-800/90 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Sliders className="w-5 h-5 text-amber-400" />
            <h2 className="text-base font-bold text-slate-100">
              Centro de Configuración Unificado TUG777
            </h2>
          </div>
          <p className="text-xs text-slate-400">
            Todos los controles viven aquí para mantener el Terminal limpio. Cada cambio sincroniza el módulo completo sin detener tus pestañas activas.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={savingConfig}
            onClick={() => void onSaveFullConfig()}
            className={`px-3.5 py-2 rounded-md text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              configSavedOk
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100'
            }`}
          >
            {configSavedOk ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
            {savingConfig ? 'Sellando...' : configSavedOk ? 'Bóveda Sellada' : 'Guardar en Nube (Pausa Segura)'}
          </button>

          <button
            type="submit"
            className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            Aplicar y Sincronizar Módulo
          </button>
        </div>
      </section>

      {presetNotice && (
        <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/40 text-xs text-emerald-300 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{presetNotice}</span>
          </div>
          <button type="button" onClick={() => setPresetNotice('')} className="text-emerald-200 hover:text-white text-[11px]">
            Cerrar
          </button>
        </div>
      )}

      {/* Section 1: Operational Mode, Bias Lock, Kill Switch, Wallet & MEV */}
      <section className="bg-[#0F131A] border border-slate-800/90 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-100">
              1. Modos de Operación, Bias Lock y Escudos de Riesgo
            </h3>
            <p className="text-xs text-slate-400">
              Ajustes en vivo sincronizados con el motor en la nube y el navegador.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                soundEngine.click();
                onOpenApiModal();
              }}
              className={`px-3 py-2 rounded-md text-xs font-bold inline-flex items-center gap-1.5 border whitespace-nowrap shrink-0 ${
                apiConnected
                  ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30'
                  : 'bg-amber-500/15 border-amber-500/50 text-amber-300 hover:bg-amber-500/25'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              {apiConnected ? 'API Wallet Conectada' : 'Configurar API Wallet'}
            </button>
            <button
              type="button"
              onClick={() => {
                soundEngine.click();
                void onAuditMevFilters();
              }}
              className="px-3 py-2 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap shrink-0"
            >
              Auditar Escudo MEV
            </button>
            <button
              type="button"
              onClick={() => {
                soundEngine.click();
                onOpenParamsModal();
              }}
              className="px-3 py-2 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 whitespace-nowrap shrink-0"
            >
              Vista Modal IA
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* 3 Unified Brain Modes */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-300">Modo de Decisión</label>
            <div className="grid grid-cols-3 bg-[#090B0E] p-1 rounded-md border border-slate-800 gap-1">
              {(
                [
                  { id: 'strategy', label: 'Estrategia' },
                  { id: 'ai', label: 'IA' },
                  { id: 'strategy_ai', label: 'Estrategia + IA' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    voiceEngine.unlockFromUserGesture();
                    soundEngine.click();
                    voiceEngine.speak(`¡Modo ${m.label} al mando, socio!`, true);
                    void onUpdateConfigPatch({ mode: m.id as TradingMode });
                  }}
                  className={`px-2 py-2 rounded text-xs font-semibold transition-colors whitespace-nowrap ${
                    config.mode === m.id
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Global Bias Lock */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-300">Bias Lock Global</label>
            <div className="grid grid-cols-4 bg-[#090B0E] p-1 rounded-md border border-slate-800 gap-1">
              {(['AMBOS', 'SOLO_LONG', 'SOLO_SHORT', 'PAUSA'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    soundEngine.click();
                    voiceEngine.speak(`Sesgo global cambiado a ${mode.replace('_', ' ')}, chico.`, true);
                    void onUpdateConfigPatch({ globalBiasLock: mode as BiasLockMode });
                  }}
                  className={`py-2 px-1 rounded text-[11px] font-bold transition-colors whitespace-nowrap ${
                    (config.globalBiasLock || 'AMBOS') === mode
                      ? mode === 'PAUSA'
                        ? 'bg-red-500/30 text-red-200 border border-red-500/60'
                        : 'bg-amber-500 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {mode.replace('_', ' ')}
                </button>
              ))}
            </div>
          </div>

          {/* Kill Switch Live Toggle */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-300">
              Kill Switch Auto-Cierre (-{config.dailyMaxLossPct ?? 2.5}% diario)
            </label>
            <button
              type="button"
              onClick={() => {
                voiceEngine.unlockFromUserGesture();
                const next = !Boolean(config.killSwitchEnabled);
                soundEngine.click();
                voiceEngine.speakMontana(next ? 'KILL_SWITCH_ON' : 'KILL_SWITCH_OFF', true);
                void onUpdateConfigPatch({ killSwitchEnabled: next });
              }}
              className={`w-full py-2.5 px-3 rounded-md text-xs font-bold inline-flex items-center justify-center gap-2 border transition-colors whitespace-nowrap ${
                config.killSwitchEnabled
                  ? 'bg-red-600/85 border-red-400 text-white'
                  : 'bg-[#090B0E] border-slate-700 text-slate-300 hover:border-slate-500'
              }`}
            >
              <ShieldCheck className="w-4 h-4" />
              {config.killSwitchEnabled
                ? `Kill Switch ON (-${config.dailyMaxLossPct ?? 2.5}%)`
                : 'Kill Switch OFF (Sin Bloqueos)'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Bloqueo por Par JSON (ej: {`{"BTC":"SOLO_LONG","ETH":"PAUSA"}`})
            </label>
            <input
              type="text"
              value={pairBiasLocksJson}
              onChange={(e) => setPairBiasLocksJson(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Watchlist Activa (CSV)</label>
            <input
              type="text"
              value={watchlistCoinsCsv}
              onChange={(e) => setWatchlistCoinsCsv(e.target.value)}
              placeholder="BTC,ETH,SOL,HYPE"
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>
      </section>

      {/* Section 2: Tony Montana Voice, Hands-Free Mic, PWA Web App & Google OAuth */}
      <section className="bg-[#0F131A] border border-slate-800/90 rounded-lg p-5 space-y-4">
        <div className="border-b border-slate-800/80 pb-3">
          <h3 className="text-sm font-bold text-slate-100">
            2. Voz Tony Montana (Scarface), Manos Libres, App Web PWA y Cuenta Google OAuth
          </h3>
          <p className="text-xs text-slate-400">
            Voz grave con mentalidad ambiciosa y jerga callejera, comandos por micrófono, instalación web PWA y sincronización OAuth.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Voice ON/OFF */}
          <button
            type="button"
            onClick={onToggleVoiceNarrator}
            className={`px-3.5 py-2.5 rounded-md border text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              voiceNarratorEnabled
                ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                : 'bg-[#090B0E] border-slate-800 text-slate-400'
            }`}
          >
            {voiceNarratorEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            {voiceNarratorEnabled ? 'Voz Tony Montana ON' : 'Voz OFF'}
          </button>

          {/* Test Tony Montana Voice */}
          <button
            type="button"
            onClick={() => {
              soundEngine.click();
              voiceEngine.testVoice(voiceCustomLine.trim() || undefined);
            }}
            className="px-3.5 py-2.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Volume2 className="w-4 h-4" />
            Probar Voz Scarface
          </button>

          {/* Hands-Free Mic Toggle */}
          <button
            type="button"
            onClick={onToggleVoiceMic}
            className={`px-3.5 py-2.5 rounded-md text-xs font-bold inline-flex items-center gap-1.5 border whitespace-nowrap shrink-0 ${
              listeningVoice
                ? 'bg-red-600/20 border-red-500 text-red-300'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-100'
            }`}
          >
            {listeningVoice ? <Mic className="w-4 h-4 text-red-400" /> : <MicOff className="w-4 h-4 text-slate-400" />}
            {listeningVoice ? 'Manos Libres ACTIVO' : 'Activar Manos Libres'}
          </button>

          {/* PWA Web App Install */}
          <PWAInstallButton
            isInstallable={isInstallable}
            isInstalled={isInstalled}
            isIOS={isIOS}
            onInstall={onTriggerPwaInstall}
            variant="toolbar"
          />

          {/* Google OAuth Sign In / Sign Out */}
          {user ? (
            <button
              type="button"
              onClick={() => {
                soundEngine.click();
                void onSignOutOAuth();
              }}
              className="px-3.5 py-2.5 rounded-md bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/30 text-xs font-bold text-emerald-300 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <LogOut className="w-4 h-4" />
              Cerrar OAuth ({user.displayName?.split(' ')[0] || user.email?.split('@')[0] || 'Activo'})
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={oauthLoading}
                onClick={() => void onSignInOAuth(false)}
                className="px-3.5 py-2.5 rounded-md bg-slate-100 hover:bg-white disabled:opacity-50 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <LogIn className="w-4 h-4" />
                {oauthLoading ? 'Conectando OAuth...' : 'Ingresar Google OAuth'}
              </button>
              {!inIframe && (
                <button
                  type="button"
                  disabled={oauthLoading}
                  onClick={() => void onSignInOAuth(true)}
                  className="px-3.5 py-2.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-200 text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  OAuth por Redirección
                </button>
              )}
            </>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={voiceCustomLine}
            onChange={(e) => setVoiceCustomLine(e.target.value)}
            placeholder="Frase para probar la actitud de Tony Montana..."
            className="flex-1 bg-[#090B0E] border border-slate-700 rounded-md px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-amber-500"
          />
          <button
            type="button"
            onClick={() => {
              soundEngine.click();
              voiceEngine.speak(
                '¡Oye chico! El mundo es tuyo, pero nunca subestimes el riesgo. Cortamos rápido y cobramos grande.',
                true
              );
            }}
            className="px-3 py-2 rounded-md bg-[#090B0E] border border-slate-700 hover:border-amber-500/50 text-xs font-semibold text-amber-300 whitespace-nowrap shrink-0"
          >
            Frase Mentalidad Scarface
          </button>
        </div>
      </section>

      {/* Section 3: Neural Engine, WarCore, Gemini Free & Montana Cloud */}
      <section className="bg-[#0F131A] border border-slate-800/90 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-100">
              3. Motor Neuronal WarCore / OpenAI v1 / Gemini Gratis & Montana Cloud (`mcloud`)
            </h3>
            <p className="text-xs text-slate-400">
              Presets soberanos, salud del servidor cloud nativo y diagnóstico de `mcloud`.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={healthTesting}
              onClick={() => void testBackendHealth()}
              className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <PlugZap className="w-3.5 h-3.5" />
              {healthTesting ? 'Verificando...' : 'Verificar Motor Cloud'}
            </button>
            <button
              type="button"
              onClick={applyQuantitativeCalibration}
              className="px-3 py-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Calibración Cuantitativa 0.35%
            </button>
          </div>
        </div>

        {healthStatus && (
          <div
            className={`text-xs px-3 py-2 rounded border ${
              healthStatus.ok
                ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
                : 'bg-red-500/10 border-red-500/40 text-red-300'
            }`}
          >
            {healthStatus.text}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {STANDARD_COMPATIBLE_PRESETS.map((p) => {
            const isSelected =
              p.provider === aiProvider &&
              (p.provider === 'gemini'
                ? (geminiModel || 'auto') === (p.geminiModel || p.model)
                : customAiUrl.trim() === p.url && customAiModel.trim() === p.model);
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => applyAiPreset(p)}
                className={`p-2.5 rounded-lg border text-left transition-colors ${
                  isSelected
                    ? 'bg-amber-500/15 border-amber-500 text-slate-100'
                    : 'bg-[#090B0E] border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                <div className="text-[11px] font-bold truncate">{p.label}</div>
                <div className="text-[10px] text-slate-400 truncate mt-0.5">{p.hint}</div>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => {
              soundEngine.click();
              setAiProvider('custom_ai');
            }}
            className={`p-3 rounded-lg border text-left transition-colors ${
              aiProvider === 'custom_ai'
                ? 'bg-amber-500/15 border-amber-500 text-slate-100'
                : 'bg-[#090B0E] border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <div className="text-xs font-bold flex items-center gap-1.5">
              <BrainCircuit className="w-4 h-4 text-amber-400" />
              WarCore / IA Externa Compatible (OpenAI v1)
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              Endpoint soberano WarCore, DeepSeek, OpenAI, Groq u Ollama sin depender de terceros.
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              soundEngine.click();
              setAiProvider('gemini');
            }}
            className={`p-3 rounded-lg border text-left transition-colors ${
              aiProvider === 'gemini'
                ? 'bg-amber-500/15 border-amber-500 text-slate-100'
                : 'bg-[#090B0E] border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <div className="text-xs font-bold flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-sky-400" />
              Gemini Integrado (Copiloto y Respaldo)
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              Pool rotativo `GEMINI_API_KEYS` con benchmark en vivo y auto-rotación.
            </div>
          </button>
        </div>

        {aiProvider === 'custom_ai' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-[#090B0E] p-4 rounded-lg border border-slate-800">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Endpoint Base URL (OpenAI v1)</label>
              <input
                type="text"
                placeholder="http://127.0.0.1:3010/v1"
                value={customAiUrl}
                onChange={(e) => setCustomAiUrl(e.target.value)}
                className="w-full bg-[#0F131A] border border-slate-700 rounded-md px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Nombre del Modelo</label>
              <input
                type="text"
                placeholder="warcore-sentinel-v1"
                value={customAiModel}
                onChange={(e) => setCustomAiModel(e.target.value)}
                className="w-full bg-[#0F131A] border border-slate-700 rounded-md px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>
        ) : (
          <div className="bg-[#090B0E] p-4 rounded-lg border border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-slate-300">
                Modelo activo:{' '}
                <span className="text-emerald-300 font-mono-tabular font-bold">{geminiModel || 'auto'}</span>
                {modelsMeta ? ` · Pool Keys: ${modelsMeta.keyPoolCount}` : ''}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={modelsLoading}
                  onClick={() => void loadFreeGeminiCatalog()}
                  className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${modelsLoading ? 'animate-spin' : ''}`} />
                  Refrescar Catálogo
                </button>
                <button
                  type="button"
                  disabled={benchmarkRunning}
                  onClick={() => void runFreeGeminiBenchmark()}
                  className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-bold inline-flex items-center gap-1"
                >
                  <Play className="w-3.5 h-3.5" />
                  {benchmarkRunning ? 'Probando...' : 'Probar Todos & Optimizar'}
                </button>
              </div>
            </div>
            {benchmarkError && (
              <div className="text-[11px] text-red-300">{benchmarkError}</div>
            )}
            {benchmarkData && (
              <div className="text-[11px] text-emerald-300 font-mono-tabular">
                Operativos: {benchmarkData.workingCount}/{benchmarkData.results.length}
                {benchmarkData.fastestWorkingModel ? ` · Más rápido: ${benchmarkData.fastestWorkingModel}` : ''}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setUseDeepThinking(!useDeepThinking)}
                className={`px-3 py-1.5 rounded text-xs font-bold ${
                  useDeepThinking ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                }`}
              >
                Deep Thinking: {useDeepThinking ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={() => setUseSearchGrounding(!useSearchGrounding)}
                className={`px-3 py-1.5 rounded text-xs font-bold ${
                  useSearchGrounding ? 'bg-sky-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                }`}
              >
                Google Search Grounding: {useSearchGrounding ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-300 mb-1.5">
            Guía Maestra Unificada (sincronizada entre todos los modelos)
          </label>
          <textarea
            rows={2}
            maxLength={1400}
            value={customSystemPrompt}
            onChange={(e) => setCustomSystemPrompt(e.target.value)}
            placeholder="Respeta SL 0.85% / TP 3.5%, opera barridas reales de liquidez y evita trampas..."
            className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-amber-500"
          />
        </div>

        {/* mcloud bar */}
        <div className="bg-[#090B0E] border border-slate-800 rounded-lg p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
              <Server className="w-4 h-4" />
              Montana Cloud (`mcloud` inferencia + persistencia 24/7)
            </span>
            <button
              type="button"
              onClick={() => {
                soundEngine.click();
                setMcloudEnabled(!mcloudEnabled);
              }}
              className={`px-3 py-1 rounded text-xs font-bold ${
                mcloudEnabled ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-400'
              }`}
            >
              {mcloudEnabled ? 'mcloud ON' : 'mcloud OFF'}
            </button>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={mcloudUrl}
              onChange={(e) => setMcloudUrl(e.target.value)}
              className="flex-1 bg-[#0F131A] border border-slate-700 rounded-md px-3 py-2 text-xs font-mono-tabular text-slate-100"
            />
            <button
              type="button"
              disabled={mcloudTesting}
              onClick={() => void runMcloudDiagnostic()}
              className="px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap shrink-0"
            >
              {mcloudTesting ? 'Probando mcloud...' : 'Probar Montana Cloud'}
            </button>
          </div>
          {mcloudTestResult && (
            <div
              className={`text-xs px-3 py-2 rounded border ${
                mcloudTestResult.ok
                  ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
                  : 'bg-amber-500/10 border-amber-500/40 text-amber-300'
              }`}
            >
              {mcloudTestResult.text}
            </div>
          )}
        </div>
      </section>

      {/* Section 4: Risk, Capital Sizing & 10 Strategies */}
      <section className="bg-[#0F131A] border border-slate-800/90 rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-100">
              4. Gestión de Capital, Parámetros Cuantitativos y 10 Estrategias
            </h3>
            <p className="text-xs text-slate-400">
              Reglas de apalancamiento, SL/TP, TP1/TP2/TP3, Trailing + Breakeven y pesos individuales.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSizingMode('equity_pct')}
              className={`px-3 py-1.5 rounded text-xs font-bold border ${
                sizingMode === 'equity_pct'
                  ? 'bg-emerald-500/15 border-emerald-500 text-emerald-300'
                  : 'bg-[#090B0E] border-slate-800 text-slate-400'
              }`}
            >
              Dinámico % Equity
            </button>
            <button
              type="button"
              onClick={() => setSizingMode('fixed_usd')}
              className={`px-3 py-1.5 rounded text-xs font-bold border ${
                sizingMode === 'fixed_usd'
                  ? 'bg-amber-500/15 border-amber-500 text-amber-300'
                  : 'bg-[#090B0E] border-slate-800 text-slate-400'
              }`}
            >
              Nocional Fijo USD
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Riesgo / Trade (%)</label>
            <input
              type="number"
              step="0.05"
              min={0.05}
              max={25}
              value={riskPerTradePct}
              onChange={(e) => setRiskPerTradePct(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Límite Kill Switch (%)</label>
            <input
              type="number"
              step="0.1"
              min={0.1}
              max={100}
              value={dailyMaxLossPct}
              onChange={(e) => setDailyMaxLossPct(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Apalancamiento (x)</label>
            <input
              type="number"
              min={1}
              max={50}
              value={leverage}
              onChange={(e) => setLeverage(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-amber-300 font-bold"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Máx Posiciones</label>
            <input
              type="number"
              min={1}
              max={20}
              value={maxOpenPositions}
              onChange={(e) => setMaxOpenPositions(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">% Equity Tope</label>
            <input
              type="number"
              min={1}
              max={100}
              value={capitalPctPerTrade}
              onChange={(e) => setCapitalPctPerTrade(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Piso Mín Orden ($)</label>
            <input
              type="number"
              min={0}
              max={1000}
              value={minOrderUsdFloor}
              onChange={(e) => setMinOrderUsdFloor(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Stop Loss (%)</label>
            <input
              type="number"
              step="0.05"
              min={0.05}
              max={50}
              value={slPct}
              onChange={(e) => setSlPct(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Take Profit (%)</label>
            <input
              type="number"
              step="0.5"
              min={0.2}
              max={200}
              value={tpPct}
              onChange={(e) => setTpPct(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Score Mínimo</label>
            <input
              type="number"
              min={20}
              max={95}
              value={minQuantScore}
              onChange={(e) => setMinQuantScore(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Confianza Mín (%)</label>
            <input
              type="number"
              min={35}
              max={99}
              value={minConfidence}
              onChange={(e) => setMinConfidence(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Cadencia (seg)</label>
            <input
              type="number"
              min={15}
              max={3600}
              value={scanIntervalSec}
              onChange={(e) => setScanIntervalSec(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Cooldown 3 L (hrs)</label>
            <input
              type="number"
              step="0.5"
              min={0.5}
              max={72}
              value={streakCooldownHours}
              onChange={(e) => setStreakCooldownHours(e.target.value)}
              className="w-full bg-[#090B0E] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs font-mono-tabular text-slate-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            type="button"
            onClick={() => setAutoManagePositions(!autoManagePositions)}
            className={`py-2 px-3 rounded-md text-xs font-bold border ${
              autoManagePositions
                ? 'bg-emerald-600/25 border-emerald-500/50 text-emerald-300'
                : 'bg-[#090B0E] border-slate-800 text-slate-400'
            }`}
          >
            Gestión Auto TP1/TP2/TP3: {autoManagePositions ? 'ACTIVA' : 'OFF'}
          </button>
          <button
            type="button"
            onClick={() => setTrailingStopEnabled(!trailingStopEnabled)}
            className={`py-2 px-3 rounded-md text-xs font-bold border ${
              trailingStopEnabled
                ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                : 'bg-[#090B0E] border-slate-800 text-slate-400'
            }`}
          >
            Trailing + Breakeven: {trailingStopEnabled ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            onClick={() => setUseAloEntries(!useAloEntries)}
            className={`py-2 px-3 rounded-md text-xs font-bold border ${
              useAloEntries
                ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                : 'bg-[#090B0E] border-slate-800 text-slate-300'
            }`}
          >
            Entradas: {useAloEntries ? 'ALO Post-Only' : 'IOC (1.0–1.5%)'}
          </button>
        </div>

        {/* 10 Strategies */}
        <div className="bg-[#090B0E] border border-slate-800 rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
              <Layers className="w-4 h-4" />
              10 Estrategias Cuantitativas ({effectivePlaybook.filter((s) => s.enabled).length}/10 Activas)
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  soundEngine.click();
                  onAutoCalibrateStrategies();
                }}
                className="px-2.5 py-1 rounded bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold"
              >
                Auto-Calibrar (&gt;=25 ops)
              </button>
              <button
                type="button"
                onClick={() => {
                  soundEngine.click();
                  onResetStrategyWeights();
                }}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold"
              >
                Pesos 1.0x
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {effectivePlaybook.map((st, idx) => {
              const totalTrades = st.wins + st.losses;
              const wr = totalTrades > 0 ? Math.round((st.wins / totalTrades) * 100) : null;
              const sample = getStrategySampleStatus(st);
              return (
                <div
                  key={`${st.strategyId || 'strat'}-${idx}`}
                  className="p-2.5 rounded-md bg-[#0F131A] border border-slate-800/80 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-slate-100 truncate">{st.name}</span>
                      <span className="text-[10px] font-mono-tabular text-amber-400">{st.category}</span>
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono-tabular mt-0.5">
                      {st.wins}W / {st.losses}L {wr !== null ? `(${wr}% WR)` : ''} ·{' '}
                      <span className={sample.proven ? 'text-emerald-300' : 'text-amber-300/80'}>
                        {sample.label}
                      </span>{' '}
                      ·{' '}
                      <span className={st.totalPnlUsd >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                        {formatSignedUsd(st.totalPnlUsd)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="range"
                      min={0.3}
                      max={2.5}
                      step={0.05}
                      value={st.weight}
                      onChange={(e) => onUpdateStrategy(st.strategyId, { weight: Number(e.target.value) })}
                      className="w-16 accent-amber-500 cursor-pointer"
                    />
                    <span className="text-[11px] font-mono-tabular font-bold text-amber-300 w-9 text-right">
                      {st.weight.toFixed(2)}x
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        soundEngine.click();
                        onUpdateStrategy(st.strategyId, { enabled: !st.enabled });
                      }}
                      className={`px-2 py-1 rounded text-[11px] font-bold ${
                        st.enabled
                          ? 'bg-emerald-600/25 text-emerald-300 border border-emerald-500/40'
                          : 'bg-slate-800 text-slate-500'
                      }`}
                    >
                      {st.enabled ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </form>
  );
};
