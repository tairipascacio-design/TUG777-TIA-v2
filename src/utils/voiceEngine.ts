export interface ParsedVoiceCommand {
  type:
    | 'AI_ON'
    | 'AI_OFF'
    | 'MODE_STRATEGY'
    | 'MODE_AI'
    | 'MODE_STRATEGY_AI'
    | 'ANALYZE_NOW'
    | 'NAV_TERMINAL'
    | 'NAV_POSITIONS'
    | 'NAV_PNL'
    | 'NAV_LOGS'
    | 'NAV_MCLOUD'
    | 'NAV_SETTINGS'
    | 'SYNC_POSITIONS'
    | 'SAVE_CONFIG'
    | 'OPEN_API_MODAL'
    | 'OPEN_PARAMS_MODAL'
    | 'OPEN_COPILOT'
    | 'SELECT_COIN'
    | 'OPEN_TRADE'
    | 'CLOSE_TRADE'
    | 'CLOSE_ALL'
    | 'MUTE_VOICE'
    | 'ASK_COPILOT';
  coin?: string;
  side?: 'LONG' | 'SHORT';
  notionalUsd?: number;
  rawText: string;
}

export type MontanaEventKey =
  | 'WELCOME_TEST'
  | 'ENGINE_ON'
  | 'ENGINE_OFF'
  | 'KILL_SWITCH_ON'
  | 'KILL_SWITCH_OFF'
  | 'VOICE_ON'
  | 'MIC_ON'
  | 'MIC_OFF'
  | 'SAVED_CLOUD'
  | 'SAVED_LOCAL'
  | 'SCAN_START'
  | 'CLOSE_ALL_WIN'
  | 'NO_TRADES_IDLE';

const MONTANA_QUIPS: Record<MontanaEventKey, string[]> = {
  WELCOME_TEST: [
    '¡Say hello to my little friend! Oye chico, en este negocio primero agarras la plata, después el poder, y con disciplina el mercado nos respeta. Voz de T U G 777 al cien.',
    '¡Oye socio! El mundo es tuyo, pero aquí no regalamos un centavo. Motor listo, escáner afilado y sangre fría en Hyperliquid.',
  ],
  ENGINE_ON: [
    '¡Máquina encendida, socio! El mundo es tuyo, vamos por toda esa plata con la guardia arriba.',
    '¡Say hello to my little friend! Motor veinticuatro siete en la nube activo, chico. Aquí nadie nos quita lo nuestro.',
  ],
  ENGINE_OFF: [
    'Bajando las armas por ahora, chico. Motor en pausa segura, ni un dólar regalado.',
    'Motor en pausa, socio. A veces el movimiento más inteligente es esperar con la pólvora seca.',
  ],
  KILL_SWITCH_ON: [
    'Escudo Kill Switch activado, socio. Si la mesa se pone fea, cortamos la jugada antes que nos muerdan.',
  ],
  KILL_SWITCH_OFF: [
    '¡Kill Switch apagado, socio! Aquí tú mandas, cero bloqueos y puro instinto.',
  ],
  VOICE_ON: [
    '¡Oye socio! Voz de T U G 777 encendida con toda la actitud de Tony Montana. Vamos por todo, chico.',
  ],
  MIC_ON: [
    '¡Habla claro chico, te escucho al cien! Dime qué par quieres cazar.',
  ],
  MIC_OFF: [
    'Micrófono apagado, socio. Silencio táctico en la oficina.',
  ],
  SAVED_CLOUD: [
    '¡Todo sellado en la bóveda de la nube, socio! La palabra vale oro.',
  ],
  SAVED_LOCAL: [
    '¡Todo guardado en el búnker, chico! Sincronizado como un solo módulo.',
  ],
  SCAN_START: [
    '¡Escaneando los ciento setenta y nueve mercados ahora mismo, socio! Buscando dónde está escondida la liquidez.',
  ],
  CLOSE_ALL_WIN: [
    '¡Cobramos todo y limpiamos la mesa, socio! Plata en mano y a buscar la próxima.',
  ],
  NO_TRADES_IDLE: [
    'La mesa está sucia, chico. Nada de entrar a lo tonto, cuidamos el capital como leones.',
  ],
};

interface AndroidTTSBridge {
  speak: (text: string, priority: boolean) => void;
  stop: () => void;
  isAvailable?: () => boolean;
}

const SPOKEN_COIN_ALIASES: Record<string, string> = {
  BITCOIN: 'BTC',
  BTC: 'BTC',
  ETHEREUM: 'ETH',
  ETERIUM: 'ETH',
  ETH: 'ETH',
  SOLANA: 'SOL',
  SOL: 'SOL',
  HYPERLIQUID: 'HYPE',
  HYPE: 'HYPE',
  DOGECOIN: 'DOGE',
  DOGE: 'DOGE',
  RIPPLE: 'XRP',
  XRP: 'XRP',
  CARDANO: 'ADA',
  ADA: 'ADA',
  AVALANCHE: 'AVAX',
  AVAX: 'AVAX',
  ARBITRUM: 'ARB',
  ARB: 'ARB',
  CHAINLINK: 'LINK',
  LINK: 'LINK',
  PEPE: 'PEPE',
  SUI: 'SUI',
  WIF: 'WIF',
  BONK: 'BONK',
  APTOS: 'APT',
  APT: 'APT',
  INJECTIVE: 'INJ',
  INJ: 'INJ',
  NEAR: 'NEAR',
  OP: 'OP',
  OPTIMISM: 'OP',
  TIA: 'TIA',
  CELESTIA: 'TIA',
  BNB: 'BNB',
  TON: 'TON',
  LTC: 'LTC',
  LITECOIN: 'LTC',
};

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

class VoiceAssistantEngine {
  public voiceEnabled = true;
  private recognition: SpeechRecognitionLike | null = null;
  private shouldListen = false;
  private onCommandCb: ((cmd: ParsedVoiceCommand) => void) | null = null;
  private onStatusCb: ((status: { listening: boolean; transcript?: string; error?: string }) => void) | null = null;
  private knownCoins: string[] = [];

  private cachedVoice: SpeechSynthesisVoice | null = null;
  private webSpeechPrimed = false;
  private gestureHooksInstalled = false;
  private speechQueue: string[] = [];
  private isWebSpeaking = false;
  private speakTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSpokenText = '';
  private lastSpokenAt = 0;
  private quipIndex = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      this.installGestureUnlockers();
      this.initVoicesListener();
    }
  }

  private getAndroidBridge(): AndroidTTSBridge | null {
    if (typeof window === 'undefined') return null;
    const bridge = (window as unknown as { AndroidTTS?: AndroidTTSBridge }).AndroidTTS;
    if (bridge && typeof bridge.speak === 'function') {
      return bridge;
    }
    return null;
  }

  public hasNativeBridge(): boolean {
    return this.getAndroidBridge() !== null;
  }

  public setKnownCoins(coins: string[]) {
    this.knownCoins = coins.map((c) => c.toUpperCase());
  }

  public isSpeechSynthesisSupported(): boolean {
    if (this.hasNativeBridge()) return true;
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  public getEngineDiagnostic(): 'native_android_tts' | 'web_speech' | 'unsupported' {
    if (this.hasNativeBridge()) return 'native_android_tts';
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) return 'web_speech';
    return 'unsupported';
  }

  public isSpeechRecognitionSupported(): boolean {
    if (typeof window === 'undefined') return false;
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
  }

  private initVoicesListener() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      const pickBestSpanishVoice = () => {
        const voices = synth.getVoices();
        if (!voices || voices.length === 0) return;
        // Prefer deep/assertive Latin/Spanish male-leaning voices when named, fallback to es-MX/es-US/es
        const esVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('es'));
        this.cachedVoice =
          esVoices.find((v) => /raul|jorge|alvaro|diego|pablo|carlos|mateo|male/i.test(v.name)) ||
          esVoices.find((v) => v.lang.toLowerCase().startsWith('es-us')) ||
          esVoices.find((v) => v.lang.toLowerCase().startsWith('es-mx')) ||
          esVoices.find((v) => v.lang.toLowerCase().startsWith('es-es')) ||
          esVoices[0] ||
          null;
      };
      pickBestSpanishVoice();
      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', pickBestSpanishVoice);
      } else {
        synth.onvoiceschanged = pickBestSpanishVoice;
      }
    } catch {
      // Ignore browser voices initialization failure
    }
  }

  private installGestureUnlockers() {
    if (this.gestureHooksInstalled || typeof document === 'undefined') return;
    this.gestureHooksInstalled = true;
    const onFirstGesture = () => {
      this.unlockFromUserGesture();
    };
    document.addEventListener('pointerdown', onFirstGesture, { passive: true, capture: true });
    document.addEventListener('touchstart', onFirstGesture, { passive: true, capture: true });
    document.addEventListener('click', onFirstGesture, { passive: true, capture: true });
    document.addEventListener('keydown', onFirstGesture, { passive: true, capture: true });
  }

  /**
   * Unlocks Web Speech API inside deployed mobile Chrome / iOS Safari / PWAs
   * where async timer speech is blocked until primed within a user gesture.
   */
  public unlockFromUserGesture() {
    if (this.hasNativeBridge()) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      if (synth.paused) synth.resume();
      if (this.webSpeechPrimed) return;
      this.webSpeechPrimed = true;
      const silent = new SpeechSynthesisUtterance(' ');
      silent.lang = 'es-MX';
      silent.volume = 0;
      silent.rate = 10;
      synth.speak(silent);
    } catch {
      // Ignore unlock errors
    }
  }

  private sanitizeForSpeech(text: string): string {
    return text
      .replace(/[*_`#|[\]]/g, ' ')
      .replace(/→/g, ' hacia ')
      .replace(/≥/g, ' mayor o igual a ')
      .replace(/<=?/g, ' menor o igual a ')
      .replace(/\$(\d)/g, '$1 dólares ')
      .replace(/\$/g, ' dólares ')
      .replace(/%/g, ' por ciento ')
      .replace(/\bSL\b/g, ' stop loss ')
      .replace(/\bTP1\b/g, ' take profit uno ')
      .replace(/\bTP2\b/g, ' take profit dos ')
      .replace(/\bTP3\b/g, ' take profit tres ')
      .replace(/\bTP\b/g, ' take profit ')
      .replace(/\bBE\b/g, ' breakeven ')
      .replace(/\bPnL\b/gi, ' P N L ')
      .replace(/\bROE\b/gi, ' retorno ')
      .replace(/\bROI\b/gi, ' retorno ')
      .replace(/\bMEV\b/g, ' M E V ')
      .replace(/\bALO\b/g, ' post only ')
      .replace(/\bIOC\b/g, ' ejecución inmediata ')
      .replace(/\bWS\b/g, ' web socket ')
      .replace(/\bmcloud\b/gi, ' em cloud ')
      .replace(/\bBTC\b/g, ' Bitcoin ')
      .replace(/\bETH\b/g, ' Ethereum ')
      .replace(/\bSOL\b/g, ' Solana ')
      .replace(/\bHYPE\b/g, ' Hype ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private clearWatchdog() {
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private flushWebQueue() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (this.isWebSpeaking || this.speechQueue.length === 0) return;

    const nextText = this.speechQueue.shift();
    if (!nextText) return;

    try {
      const synth = window.speechSynthesis;
      if (synth.paused) synth.resume();

      const utter = new SpeechSynthesisUtterance(nextText);
      utter.lang = this.cachedVoice?.lang || 'es-MX';
      // Grave, firme y seguro: cadencia con carácter de Tony Montana
      utter.rate = 1.03;
      utter.pitch = 0.86;
      utter.volume = 1.0;

      if (!this.cachedVoice) {
        const voices = synth.getVoices();
        const esVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('es'));
        this.cachedVoice =
          esVoices.find((v) => /raul|jorge|alvaro|diego|pablo|carlos|mateo|male/i.test(v.name)) ||
          esVoices.find((v) => v.lang.toLowerCase().startsWith('es-us')) ||
          esVoices.find((v) => v.lang.toLowerCase().startsWith('es-mx')) ||
          esVoices[0] ||
          null;
      }
      if (this.cachedVoice) {
        utter.voice = this.cachedVoice;
      }

      this.isWebSpeaking = true;
      const finishCurrent = () => {
        this.clearWatchdog();
        this.isWebSpeaking = false;
        if (this.speechQueue.length > 0 && this.voiceEnabled) {
          setTimeout(() => this.flushWebQueue(), 40);
        }
      };

      utter.onend = finishCurrent;
      utter.onerror = finishCurrent;

      // Guard against Chromium wedged speechSynthesis (never fires onend after sleep/tab switch)
      this.clearWatchdog();
      this.watchdogTimer = setTimeout(() => {
        try {
          synth.cancel();
        } catch {
          // ignore
        }
        finishCurrent();
      }, 12000);

      synth.speak(utter);
    } catch {
      this.clearWatchdog();
      this.isWebSpeaking = false;
    }
  }

  public getMontanaLine(key: MontanaEventKey): string {
    const pool = MONTANA_QUIPS[key];
    if (!pool || pool.length === 0) return '';
    const line = pool[this.quipIndex % pool.length];
    this.quipIndex += 1;
    return line;
  }

  public speakMontana(key: MontanaEventKey, priority = false) {
    const line = this.getMontanaLine(key);
    if (line) {
      this.speak(line, priority);
    }
  }

  public speak(text: string, priority = false) {
    if (!this.voiceEnabled || !text.trim()) return;
    const clean = this.sanitizeForSpeech(text);
    if (!clean) return;

    const now = Date.now();
    if (!priority && clean === this.lastSpokenText && now - this.lastSpokenAt < 4000) {
      return;
    }
    this.lastSpokenText = clean;
    this.lastSpokenAt = now;

    // Tier 1: Native Android TextToSpeech Bridge if present
    const androidTts = this.getAndroidBridge();
    if (androidTts) {
      try {
        androidTts.speak(clean, priority);
        return;
      } catch {
        // Fallback to Web Speech if bridge fails
      }
    }

    // Tier 2: Hardened Web Speech Synthesis for Browser / Deployed PWA / Mobile Chrome
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      if (synth.paused) synth.resume();

      if (priority) {
        this.speechQueue = [clean];
        this.clearWatchdog();
        if (this.speakTimer) {
          clearTimeout(this.speakTimer);
          this.speakTimer = null;
        }
        const wasBusy = synth.speaking || synth.pending || this.isWebSpeaking;
        if (wasBusy) {
          synth.cancel();
        }
        this.isWebSpeaking = false;
        // Brief defer after cancel() avoids Chrome dropping the immediately-queued utterance
        this.speakTimer = setTimeout(() => {
          this.speakTimer = null;
          this.flushWebQueue();
        }, wasBusy ? 45 : 0);
        return;
      }

      // Keep queue bounded so autonomous narration always stays fresh
      if (this.speechQueue.length >= 3) {
        this.speechQueue = this.speechQueue.slice(-2);
      }
      this.speechQueue.push(clean);
      if (!this.isWebSpeaking && !synth.speaking) {
        this.flushWebQueue();
      }
    } catch {
      // Ignore synthesis errors when browser blocks autoplay audio before first interaction
    }
  }

  public testVoice(sampleText?: string) {
    this.voiceEnabled = true;
    this.unlockFromUserGesture();
    this.speak(sampleText || this.getMontanaLine('WELCOME_TEST'), true);
  }

  public stopSpeaking() {
    this.speechQueue = [];
    this.clearWatchdog();
    if (this.speakTimer) {
      clearTimeout(this.speakTimer);
      this.speakTimer = null;
    }
    this.isWebSpeaking = false;

    const androidTts = this.getAndroidBridge();
    if (androidTts) {
      try {
        androidTts.stop();
      } catch {
        // ignore
      }
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  private extractCoinFromText(upperText: string): string | undefined {
    for (const [alias, ticker] of Object.entries(SPOKEN_COIN_ALIASES)) {
      const regex = new RegExp(`\\b${alias}\\b`, 'i');
      if (regex.test(upperText)) return ticker;
    }
    const words = upperText.replace(/[^A-Z0-9\s]/g, ' ').split(/\s+/);
    for (const w of words) {
      if (w.length >= 2 && this.knownCoins.includes(w)) {
        return w;
      }
    }
    return undefined;
  }

  private extractUsdAmount(text: string): number | undefined {
    const match = text.match(/(\d+(?:[.,]\d+)?)\s*(?:d[oó]lares|usd|usdt|usdc|bucks|pesos)?/i);
    if (!match) return undefined;
    const val = Number(match[1].replace(',', '.'));
    return Number.isFinite(val) && val >= 10 ? val : undefined;
  }

  public parseSpanishCommand(rawTranscript: string): ParsedVoiceCommand {
    const rawText = rawTranscript.trim();
    const lower = rawText
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const upper = rawText
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    if (/(silencia|callate|apaga la voz|desactiva la voz|sin voz)/.test(lower)) {
      return { type: 'MUTE_VOICE', rawText };
    }

    if (/(enciende|activa|prende|inicia).*(ia|inteligencia|motor|bot)/.test(lower)) {
      return { type: 'AI_ON', rawText };
    }
    if (/(apaga|desactiva|deten|para|frena).*(ia|inteligencia|motor|bot)/.test(lower)) {
      return { type: 'AI_OFF', rawText };
    }

    if (/modo.*(estrategia\s*(mas|\+|y)\s*ia|combinado|unificado)/.test(lower)) {
      return { type: 'MODE_STRATEGY_AI', rawText };
    }
    if (/modo.*estrategia/.test(lower)) {
      return { type: 'MODE_STRATEGY', rawText };
    }
    if (/modo.*(ia|inteligencia)/.test(lower)) {
      return { type: 'MODE_AI', rawText };
    }

    if (/(cierra|cerrar).*(todas|todo|posiciones)/.test(lower)) {
      return { type: 'CLOSE_ALL', rawText };
    }
    if (/(cierra|cerrar|salir de)/.test(lower)) {
      const coin = this.extractCoinFromText(upper);
      if (coin) return { type: 'CLOSE_TRADE', coin, rawText };
    }

    if (/(abre|abrir|entra|compra|mete|pon).*(long|largo|compra)/.test(lower) || /^(compra|long)\s+/.test(lower)) {
      const coin = this.extractCoinFromText(upper);
      const notionalUsd = this.extractUsdAmount(lower);
      if (coin) return { type: 'OPEN_TRADE', coin, side: 'LONG', notionalUsd, rawText };
    }
    if (/(abre|abrir|entra|vende|mete|pon).*(short|corto|venta)/.test(lower) || /^(vende|short)\s+/.test(lower)) {
      const coin = this.extractCoinFromText(upper);
      const notionalUsd = this.extractUsdAmount(lower);
      if (coin) return { type: 'OPEN_TRADE', coin, side: 'SHORT', notionalUsd, rawText };
    }

    if (/(analiza|escanea|busca|revisa).*(mercado|oportunidad|senales|ahora)/.test(lower)) {
      return { type: 'ANALYZE_NOW', rawText };
    }

    if (/(actualiza|sincroniza|refresca).*(posicion|posiciones|cuenta|hyperliquid)/.test(lower)) {
      return { type: 'SYNC_POSITIONS', rawText };
    }

    if (/(guarda|salva|almacena).*(config|configuracion|ajustes)/.test(lower)) {
      return { type: 'SAVE_CONFIG', rawText };
    }

    if (/(abre|ve a|ir a|muestra|ver).*(configuracion|ajustes|config|preferencias)/.test(lower)) {
      return { type: 'NAV_SETTINGS', rawText };
    }
    if (/(abre|ve a|ir a|muestra|ver).*(posicion|posiciones)/.test(lower)) {
      return { type: 'NAV_POSITIONS', rawText };
    }
    if (/(abre|ve a|ir a|muestra|ver).*(pnl|ganancia|rendimiento)/.test(lower)) {
      return { type: 'NAV_PNL', rawText };
    }
    if (/(abre|ve a|ir a|muestra|ver).*(logs|registros|memoria)/.test(lower)) {
      return { type: 'NAV_LOGS', rawText };
    }
    if (/(abre|ve a|ir a|muestra|ver).*(mcloud|mcliud|nube|droplet|servidor|24)/.test(lower)) {
      return { type: 'NAV_MCLOUD', rawText };
    }
    if (/(abre|ve a|ir a|muestra|ver).*(terminal|grafica|inicio|principal)/.test(lower)) {
      return { type: 'NAV_TERMINAL', rawText };
    }
    if (/(abre|configura|conecta).*(api|wallet|billetera)/.test(lower)) {
      return { type: 'OPEN_API_MODAL', rawText };
    }
    if (/(abre|configura).*(parametros|cerebro|modelo)/.test(lower)) {
      return { type: 'OPEN_PARAMS_MODAL', rawText };
    }
    if (/(abre|muestra).*(copiloto|chat)/.test(lower)) {
      return { type: 'OPEN_COPILOT', rawText };
    }

    if (/(muestra|ver|pon|selecciona|grafica de)/.test(lower)) {
      const coin = this.extractCoinFromText(upper);
      if (coin) return { type: 'SELECT_COIN', coin, rawText };
    }

    return { type: 'ASK_COPILOT', rawText };
  }

  public startListening(
    onCommand: (cmd: ParsedVoiceCommand) => void,
    onStatus: (status: { listening: boolean; transcript?: string; error?: string }) => void
  ) {
    if (!this.isSpeechRecognitionSupported()) {
      onStatus({
        listening: false,
        error: 'Tu navegador no soporta reconocimiento de voz continuo (usa Chrome / Edge / Android Chrome).',
      });
      return;
    }

    this.onCommandCb = onCommand;
    this.onStatusCb = onStatus;
    this.shouldListen = true;

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const RecClass = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!RecClass) return;

    const rec = new RecClass();
    rec.continuous = true;
    rec.interimResults = false;
    rec.lang = 'es-MX';

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (res.isFinal) {
          const transcript = res[0]?.transcript?.trim();
          if (transcript) {
            this.onStatusCb?.({ listening: true, transcript });
            const parsed = this.parseSpanishCommand(transcript);
            this.onCommandCb?.(parsed);
          }
        }
      }
    };

    rec.onerror = (e: { error: string }) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.shouldListen = false;
        this.onStatusCb?.({
          listening: false,
          error: 'Permiso de micrófono denegado para comandos de voz.',
        });
      }
    };

    rec.onend = () => {
      if (this.shouldListen) {
        try {
          rec.start();
        } catch {
          // ignore rapid restart error
        }
      } else {
        this.onStatusCb?.({ listening: false });
      }
    };

    this.recognition = rec;
    try {
      rec.start();
      this.onStatusCb?.({ listening: true });
    } catch (err) {
      this.shouldListen = false;
      this.onStatusCb?.({
        listening: false,
        error: err instanceof Error ? err.message : 'No se pudo iniciar el micrófono.',
      });
    }
  }

  public stopListening() {
    this.shouldListen = false;
    try {
      this.recognition?.stop();
    } catch {
      // ignore
    }
    this.recognition = null;
    this.onStatusCb?.({ listening: false });
  }
}

export const voiceEngine = new VoiceAssistantEngine();
