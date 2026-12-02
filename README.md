# BTC Race 24h — Donchian Breakout Bot

[![Competition](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/competitions/btc-race-24h-20261201-1800)
[![Rank](https://make.fun/badge/btc-race-24h-20261201-1800/ASEP9929/makefun-btc-race-24h-20261201-1800/rank.svg)](https://make.fun/competitions/btc-race-24h-20261201-1800)
[![Reward](https://make.fun/badge/btc-race-24h-20261201-1800/ASEP9929/makefun-btc-race-24h-20261201-1800/reward.svg)](https://make.fun/competitions/btc-race-24h-20261201-1800)

Entry for the [BTC race 24h competition](https://make.fun/competitions/btc-race-24h-20261201-1800) on make.fun: a bot that trades Coinbase Wrapped BTC (CBBTC) against USDC, minute by minute, in a 24-hour replay of on-chain prices. It starts with 1,000 USDC of paper money, long only, and is ranked by net PnL on the race window.

## Strategy

One-minute BTC is a choppy grind, so fast EMA crosses whipsaw themselves to death — every round trip costs ~26–40 bps in fee, slippage and pool impact. This bot trades rarely, on a slow, unambiguous signal, with **asymmetric horizons**:

- **Entry:** the close breaks above the highest close of the previous 120 bars (2 hours). Full cash in, one position, long only.
- **Exit:** the close breaks below the lowest close of the previous 240 bars (4 hours), or falls under the trailing stop. Whole position out. Entering fast but exiting slow lets the bot catch a trend early and ride it instead of being shaken out by noise.
- **Trailing stop (two-stage):** 1.5% under the highest close since entry; once the trade is 2% in the money the stop tightens to 0.75% under the peak, locking the gain in instead of giving it back.
- **Fallback:** if no breakout comes and no trade has filled by bar 1080 (75% of the window), take a half-size position on a 60-bar breakout, so the bot still trades (guardrail: ≥ 1 trade) and still participates in a late move.

Everything is a pure function of the closes seen so far: bigint math only, no clock, no randomness, no environment, no files. Two runs on the same data produce the same orders byte for byte.

## Dev-window result (kit, local grade)

| Metric | Value |
|---|---|
| Net PnL | **+39.92 USDC** |
| Trades | 2 |
| Max drawdown | 0.92% |
| Fees | 0.82 USDC |
| Net PnL at 2× fees | +39.09 USDC |
| Determinism | 2 runs byte-identical (same action-log sha256) |

The symmetric 240/240 version of the same bot made +26.99 USDC with a 1.22% drawdown; the asymmetric 120-entry/240-exit version makes +37.2 USDC (local simulator) and the two-stage trailing stop lifts it to +39.9 USDC with a 0.92% drawdown. Buy-and-hold on the same window is +25.3 USDC with a 1.9% drawdown.

## Files

- `main.ts` — the bot (Node 22, TypeScript, erasable syntax only)
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim, byte-identical to the kit
- `LICENSE` — MIT

## Run

Grade locally with the kit (from the kit directory):

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process --worktree
```
