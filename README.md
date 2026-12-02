# BTC Scalp-Race Bot

A deterministic paper-trading bot for the make.fun bounty "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours".

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/gdgeges/btc-race-4h-entry/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/gdgeges/btc-race-4h-entry/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Entry for the make.fun competition `btc-race-4h-20261201-1000`: a bot that
trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, starting
with $1,000 of paper money, for the highest net PnL on a 4-hour race window.

## How to run

The grader runs `node /bot/main.ts`. No install step, no network, standard
library only (plus the vendored protocol shim in `vendor/`).

## Strategy: core-plus-pacer

The dev data carries no tradable directional edge once costs are paid:
1-minute returns have a standard deviation near 7.5 bps and a lag-1
autocorrelation of only about +0.11, while a full-size round trip costs
about 26 bps in fees, slippage and pool impact. Every signal-driven
baseline in the kit (EMA cross, RSI Bollinger, ADX momentum) loses money on
the 24-hour dev window; buy-and-hold makes about +$25 on the same window
because the window drifted up about 290 bps. So this bot does not chase
signals. It:

1. **Builds a core** of about 75% of equity in $100 slices, one per bar,
   pausing only after a sharp 5-bar drop (worse than -30 bps). Small
   slices keep each fill's pool impact near 1 bp, where a single $1,000
   buy would pay about 13 bps.
2. **Paces trades** to bank the guardrail count: one small trade every 12
   bars, buying $100 when under target and selling about $110 worth when
   over it, until 24 trades are sent. Twenty trades is the minimum for the
   240-bar race window; 24 leaves room for a rejected order or two. After
   that the bot goes quiet and holds the core, so the 1,440-bar dev window
   is not churned away.
3. **Carries a trailing stop**: if equity falls 5% below its peak, it sells
   everything, waits 30 bars, then rebuilds. On the dev window the worst
   drawdown is under 3%, so the stop is insurance against a crash in the
   unseen race window, not a routine exit.

Every order caps slippage at 100 bps past the latest close, far above any
1-minute move in the dev data (worst about 25 bps). The bot is fully
deterministic: it reads only the bars the harness sends, uses no clock, no
environment and no randomness, so the same bars always give the same orders.

## Local grade (dev window, 1,440 bars)

```
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

Result on the published dev window:

| Metric | Value |
|---|---|
| Net PnL | +$16.62 |
| Return | +1.66% |
| Max drawdown | 2.71% |
| Trades | 25 |
| Rejected orders | 0 |
| Fees paid | $1.37 |
| Determinism | two runs, identical action logs |

Per 240-bar segment of the dev window (a stand-in for the 4-hour race
window), the bot makes 25 trades in every segment, with max drawdown at
most 1.39% and segment PnL from -$8.79 to +$6.05 (mean +$0.22). A
bootstrap over 60 random 240-bar windows gives mean -$1.27, median -$0.58,
10th percentile -$12.97, 90th percentile +$11.22: the race outcome is
dominated by the unseen window's drift, as it is for any bot, and this one
pays close to the minimum possible cost to meet the trade guardrail while
holding a 75% core through it.

## Files

- `main.ts` - the bot (entrypoint).
- `vendor/makefun-bars.ts` - byte-identical copy of the kit's
  `sdk/makefun-bars.ts` protocol shim.
- `LICENSE` - MIT.

## Status

Ready to submit. Paper trading only; no real money, no wallet, no
signature is involved in building or grading this entry.
