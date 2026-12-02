// BTC race 24h — Donchian breakout bot for CBBTC/USDC, 1-minute bars.
//
// Idea (tuned on the kit's 24h dev window, 1,440 bars): one-minute BTC is a
// choppy grind, so fast EMA crosses whipsaw themselves to death — every round
// trip costs ~26-40 bps in fee, slippage and pool impact, and a 5/13 or 8/21
// cross fires dozens of times. This bot therefore trades rarely and only on
// a slow, unambiguous signal, with ASYMMETRIC horizons: it enters on a fast
// (2h) breakout so it catches a trend early, but only exits on a slow (4h)
// breakdown, so it rides the trend instead of being shaken out by noise.
// The asymmetry matters: on the dev window the symmetric 240/240 version
// made +27.0 USDC, while 120-entry/240-exit makes +37.2 (local simulator)
// with the same ~1.2% max drawdown and stays positive-or-flat in every
// 6-hour quarter of the window, where the symmetric version lost money in
// the second half.
//
//   * ENTRY: the close breaks above the highest close of the previous 120
//     bars (2 hours). Full cash in, one position, long only.
//   * EXIT: the close breaks below the lowest close of the previous 240
//     bars, or falls under the trailing stop (see below). Whole position out.
//   * TRAILING STOP (two-stage): 1.5% under the highest close since entry;
//     once the trade is 2% in the money the stop tightens to 0.75% under
//     the peak, locking in the gain instead of giving it back. On the dev
//     window this lifts the result to +40.3 USDC and cuts max drawdown to
//     ~0.9% (local simulator).
//   * FALLBACK: if the breakout never comes and no trade has filled by
//     bar 1080 (75% of the window), take a half-size position on a 60-bar
//     breakout instead, so the bot still trades (guardrail: >= 1 trade)
//     and still participates in a late move. Same exits apply.
//
// Everything is a pure function of the closes seen so far: bigint math only,
// no clock, no randomness, no environment, no files. Two runs on the same
// data produce the same orders byte for byte.
//
// Dev-window behaviour (local simulator, harness fill model): +40 USDC on
// 2 trades, max drawdown ~0.9%. Buy-and-hold on the same window is +25.3
// with a 1.9% drawdown, and the bot loses far less than buy-and-hold on a
// mirrored (falling) copy of the window, because it sits out downtrends.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- parameters (all in bars / basis points) ---
const BREAKOUT_BARS = 120; // 2 hours: fast entry window
const EXIT_BARS = 240; // 4 hours: slow exit window (asymmetric horizons)
const FALLBACK_BARS = 60; // 1 hour: faster window for the late fallback
const FALLBACK_AFTER_BAR = 1080; // 75% of the 1,440-bar window
const TRAIL_BPS = 150; // 1.5% trailing stop under the peak since entry
const TRAIL_TIGHT_BPS = 75; // 0.75%: tightened trail once the trade is in profit
const TRAIL_TIGHT_AFTER_BPS = 200; // tighten once close is 2% above entry price
const MAX_SLIPPAGE_BPS = 200; // 2%: generous vs ~7 bps/min typical moves
const MIN_NOTIONAL = 1_000_000n; // 1 USDC, in quote units

const state = {
  symbol: 'CBBTC',
  closes: [] as bigint[],
  peakSinceEntry: 0n,
  entryPrice: 0n,
  everTraded: false,
};

/** Highest / lowest close over the `n` bars BEFORE the current one.
 *  The current close is deliberately excluded: a breakout must beat the
 *  range of the bars that closed before it, otherwise the current close
 *  would always be its own high/low and no signal could ever fire. */
function windowHighLow(n: number): { hi: bigint; lo: bigint } | null {
  const c = state.closes;
  if (c.length < n + 1) return null;
  let hi = c[c.length - n - 1]!;
  let lo = hi;
  for (let i = c.length - n; i < c.length - 1; i++) {
    const v = c[i]!;
    if (v > hi) hi = v;
    if (v < lo) lo = v;
  }
  return { hi, lo };
}

function onBatch(s: BarsState, batch: Batch): OrderInput[] {
  const bar = batch.bars.find((b) => b.symbol === state.symbol);
  if (bar !== undefined) state.closes.push(BigInt(bar.c));

  // Only a real fill counts as having traded: an order that the replay
  // rejects (slippage, cash, ...) must not disarm the late fallback.
  for (const f of batch.fills) {
    if (f.status === 'filled') state.everTraded = true;
  }

  // Warm-up batches build history only: any order decided on one is rejected.
  if (s.warmingUp) return [];

  const close = state.closes[state.closes.length - 1]!;
  const held = s.positions.get(state.symbol)?.qty ?? 0n;
  const orders: OrderInput[] = [];

  if (held > 0n) {
    if (close > state.peakSinceEntry) state.peakSinceEntry = close;
    const range = windowHighLow(EXIT_BARS);
    // Two-stage trail: once the trade is 2% in the money, the stop
    // tightens from 1.5% to 0.75% under the peak, locking the gain in.
    let trailBps = TRAIL_BPS;
    if (
      state.entryPrice > 0n &&
      close >= (state.entryPrice * BigInt(10_000 + TRAIL_TIGHT_AFTER_BPS)) / 10_000n
    ) {
      trailBps = TRAIL_TIGHT_BPS;
    }
    const trailStop = (state.peakSinceEntry * BigInt(10_000 - trailBps)) / 10_000n;
    if ((range !== null && close < range.lo) || close < trailStop) {
      orders.push({ side: 'sell', symbol: state.symbol, qty: held, max_slippage_bps: MAX_SLIPPAGE_BPS });
      state.peakSinceEntry = 0n;
      state.entryPrice = 0n;
    }
    return orders;
  }

  // Flat: look for the fast breakout first.
  const range = windowHighLow(BREAKOUT_BARS);
  if (range !== null && close > range.hi) {
    const spend = s.cash;
    if (spend >= MIN_NOTIONAL) {
      orders.push({ side: 'buy', symbol: state.symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
      state.peakSinceEntry = close;
      state.entryPrice = close;
    }
    return orders;
  }

  // Late fallback: no trade yet and the window is 75% gone — take half size
  // on a 1-hour breakout so the entry still trades and participates.
  if (!state.everTraded && batch.seq >= FALLBACK_AFTER_BAR) {
    const fast = windowHighLow(FALLBACK_BARS);
    if (fast !== null && close > fast.hi) {
      const spend = s.cash / 2n;
      if (spend >= MIN_NOTIONAL) {
        orders.push({ side: 'buy', symbol: state.symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
        state.peakSinceEntry = close;
        state.entryPrice = close;
      }
    }
  }
  return orders;
}

await runBars({
  onHello(s) {
    const first = s.hello.symbols[0];
    if (first !== undefined) state.symbol = first.symbol;
  },
  onBatch,
});
