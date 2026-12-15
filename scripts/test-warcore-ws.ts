import assert from 'node:assert/strict';
import http from 'node:http';
import {
  buildCompactWarcorePayload,
  warcoreConnector,
} from '../server/warcoreConnector.ts';
import { HyperliquidWsClient } from '../server/hyperliquidWs.ts';
import type { DeepAssetAnalysis, HlCandle } from '../src/types/trading.ts';

function createMockCandles(count: number): HlCandle[] {
  const now = Date.now();
  return Array.from({ length: count }, (_, idx) => {
    const base = 95000 + idx * 12;
    return {
      t: now - (count - idx) * 900_000,
      T: now - (count - idx - 1) * 900_000,
      s: 'BTC',
      i: '15m',
      o: base,
      c: base + 8,
      h: base + 15,
      l: base - 6,
      v: 125.4 + idx,
      n: 42,
    };
  });
}

const mockDeep: DeepAssetAnalysis = {
  coin: 'BTC',
  markPx: 95800,
  regime: 'TRENDING_BULL',
  direction: 'LONG',
  unifiedScore: 76,
  confidence: 78,
  decisionBand: 'SENAL_VALIDA',
  firedStrategies: ['S1_EMA_TREND', 'S4_VWAP_RECLAIM', 'S7_CVD_IMBALANCE'],
  rsi14: 58.2,
  ema9: 95710,
  ema21: 95580,
  ema55: 95120,
  adx14: 29.4,
  atrPct: 0.62,
  vwapDistPct: 0.18,
  bbWidthPct: 1.4,
  l2Imbalance: 0.34,
  spreadBps: 1.2,
  recommendedSlPct: 0.85,
  recommendedTpPct: 3.5,
  antiChaseBlocked: false,
  sweepDirection: 'LONG_SWEEP',
  trapWarnings: [],
  reasons: ['Reclaim VWAP + L2 bid absorption'],
};

async function runTests() {
  process.env.WARCORE_API_KEY = 'wc_test_sovereign_key';
  process.env.SOVEREIGN_MODE = 'STRICT';

  let mode: 'ok' | 'slow' | 'bad_gateway' | 'coalesce_delay' = 'ok';
  let completionsHitCount = 0;
  let lastAuthHeader = '';
  let lastTugKeyHeader = '';
  let lastPayloadBytes = 0;
  let lastCandleLen = 0;

  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'warcore-sentinel-v1' }] }));
      return;
    }

    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      completionsHitCount += 1;
      lastAuthHeader = String(req.headers.authorization || '');
      lastTugKeyHeader = String(req.headers['x-tug777-key'] || '');

      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        lastPayloadBytes = Buffer.byteLength(raw);
        try {
          const parsed = JSON.parse(raw) as { messages?: Array<{ content?: string }> };
          const userObj = JSON.parse(parsed.messages?.[1]?.content || '{}') as {
            symbol?: string;
            ohlcv?: unknown[];
          };
          assert.equal(userObj.symbol, 'BTC-PERP', 'Payload symbol must be normalized to BTC-PERP');
          lastCandleLen = Array.isArray(userObj.ohlcv) ? userObj.ohlcv.length : -1;
          assert.ok(lastCandleLen > 0 && lastCandleLen <= 30, `OHLCV must be <=30 candles, got ${lastCandleLen}`);
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: String(err) }));
          return;
        }

        if (mode === 'slow') {
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ choices: [{ message: { content: '{"signal":"BUY","confidence":80}' } }] }));
            }
          }, 1100);
          return;
        }

        if (mode === 'bad_gateway') {
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end('502 Bad Gateway');
          return;
        }

        const respond = () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      signal: 'BUY',
                      confidence: 82,
                      stop_loss: 0.85,
                      take_profit: 3.5,
                      reason: 'Confluencia alcista WarCore validada',
                    }),
                  },
                },
              ],
            })
          );
        };

        if (mode === 'coalesce_delay') {
          setTimeout(respond, 120);
        } else {
          respond();
        }
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

  try {
    warcoreConnector.configureTarget({ baseUrl, model: 'warcore-sentinel-v1' });
    warcoreConnector.resetCircuitBreaker();

    const warmOk = await warcoreConnector.warmUp({ baseUrl, model: 'warcore-sentinel-v1' });
    assert.equal(warmOk, true, 'Warm-up /v1/models should succeed');

    const payload = buildCompactWarcorePayload({
      coin: 'BTC',
      timeframe: '15m',
      deepAnalysis: mockDeep,
      fundingAprPct: 11.4,
      volOiRatio: 1.85,
      position: null,
      candles: createMockCandles(80),
    });

    // 1. 10 consecutive Keep-Alive + TCP_NODELAY calls
    const latencies: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const res = await warcoreConnector.inferPairSignal({
        coin: 'BTC',
        payload,
        baseUrlOverride: baseUrl,
        modelOverride: 'warcore-sentinel-v1',
        timeoutMs: 700,
      });
      assert.equal(res.ok, true, `Call ${i + 1} failed: ${res.error}`);
      assert.equal(res.action, 'LONG');
      assert.equal(res.confidence, 82);
      latencies.push(res.latencyMs);
    }
    const avgLatency = Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2));
    assert.equal(lastAuthHeader, 'Bearer wc_test_sovereign_key');
    assert.equal(lastTugKeyHeader, 'wc_test_sovereign_key');
    assert.equal(lastCandleLen, 30);

    // 2. Request coalescing (max 1 in-flight per pair)
    const hitsBeforeCoalesce = completionsHitCount;
    mode = 'coalesce_delay';
    const [r1, r2] = await Promise.all([
      warcoreConnector.inferPairSignal({ coin: 'BTC', payload, baseUrlOverride: baseUrl, timeoutMs: 700 }),
      warcoreConnector.inferPairSignal({ coin: 'BTC', payload, baseUrlOverride: baseUrl, timeoutMs: 700 }),
    ]);
    assert.equal(completionsHitCount - hitsBeforeCoalesce, 1, 'Duplicate in-flight call must coalesce to 1 HTTP hit');
    assert.equal(r1.ok, true);
    assert.equal(r2.coalesced, true);
    assert.equal(r2.action, 'HOLD');

    // 3. Strict 700ms timeout -> safe HOLD
    mode = 'slow';
    const timeoutRes = await warcoreConnector.inferPairSignal({
      coin: 'BTC',
      payload,
      baseUrlOverride: baseUrl,
      timeoutMs: 500,
    });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.action, 'HOLD');
    assert.equal(timeoutRes.fallbackToLocal, true);

    // 4. Circuit Breaker after 3 consecutive failures (1 timeout + 2 x 502s -> opens for 5s)
    mode = 'bad_gateway';
    await warcoreConnector.inferPairSignal({ coin: 'BTC', payload, baseUrlOverride: baseUrl, timeoutMs: 500 });
    const thirdFail = await warcoreConnector.inferPairSignal({ coin: 'BTC', payload, baseUrlOverride: baseUrl, timeoutMs: 500 });
    assert.equal(thirdFail.circuitOpen, true, 'Circuit breaker should open after 3 consecutive failures');

    const hitsAtCircuitOpen = completionsHitCount;
    const tFast0 = performance.now();
    const fastBlocked = await warcoreConnector.inferPairSignal({ coin: 'BTC', payload, baseUrlOverride: baseUrl, timeoutMs: 500 });
    const fastMs = performance.now() - tFast0;
    assert.equal(fastBlocked.circuitOpen, true);
    assert.equal(fastBlocked.action, 'HOLD');
    assert.equal(completionsHitCount, hitsAtCircuitOpen, 'Circuit open must not hit network');
    assert.ok(fastMs < 15, `Circuit open response must be instant, took ${fastMs.toFixed(2)}ms`);

    // 5. Live Hyperliquid Mainnet WebSocket check
    let wsConnected = false;
    let handshakeOrFirstRttMs = 0;
    let pongRttMs = 0;
    let midsReceived = 0;
    let l2Received = 0;
    const wsClient = new HyperliquidWsClient(
      {
        network: 'mainnet',
        selectedCoin: 'BTC',
        selectedInterval: '15m',
        watchlistCoins: ['BTC', 'ETH', 'SOL', 'HYPE'],
        userAddress: '',
      },
      {
        onMids: (mids) => {
          midsReceived = Object.keys(mids).length;
        },
        onL2Book: () => {
          l2Received += 1;
        },
        onCandle: () => {},
        onUserEvents: () => {},
        onStatusChange: (st) => {
          if (st.connected) {
            if (!wsConnected) {
              wsConnected = true;
              handshakeOrFirstRttMs = st.wsLatencyMs;
            } else if (st.wsLatencyMs > 0) {
              pongRttMs = st.wsLatencyMs;
            }
          }
        },
      }
    );
    wsClient.start();
    const wsWaitStart = Date.now();
    while ((!wsConnected || pongRttMs === 0 || midsReceived === 0) && Date.now() - wsWaitStart < 6000) {
      await new Promise((r) => setTimeout(r, 50));
    }
    wsClient.stop();

    console.log(
      JSON.stringify(
        {
          warcore10CallsMs: latencies,
          warcoreAvgMs: avgLatency,
          compactPayloadBytes: lastPayloadBytes,
          candlesSent: lastCandleLen,
          coalescingVerified: r2.coalesced === true,
          timeoutFallbackAction: timeoutRes.action,
          circuitBreakerFastMs: Number(fastMs.toFixed(2)),
          hyperliquidWsConnected: wsConnected,
          hyperliquidHandshakeMs: handshakeOrFirstRttMs,
          hyperliquidPongRttMs: pongRttMs,
          hyperliquidMidsCount: midsReceived,
          hyperliquidL2Events: l2Received,
        },
        null,
        2
      )
    );
  } finally {
    warcoreConnector.stopHeartbeat();
    server.close();
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
