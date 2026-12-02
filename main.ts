// BTC scalp-race bot for make.fun competition btc-race-4h-20261201-1000.
//
// Strategy: core-plus-pacer.
//
// The dev data says, loudly, that 1-minute cbBTC bars carry no tradable
// directional edge once the round-trip cost is paid: 1-minute returns have
// a standard deviation near 7.5 bps, a lag-1 autocorrelation of only about
// +0.11, and a full-size round trip costs about 26 bps in fees, slippage
// and pool impact. Every signal-driven baseline in the kit (EMA cross, RSI
// Bollinger, ADX momentum) loses money on the 24-hour dev window, while
// buy-and-hold makes about +$25 on the same window, because the window
// drifted up about 290 bps. So this bot does not chase signals. It:
//
//   1. Builds a core position of about 75% of equity in $100 slices, one
//      per bar, pausing only after a sharp 5-bar drop (worse than -30 bps).
//      Small slices keep each fill's pool impact near 1 bp, where a single
//      $1,000 buy would pay about 13 bps.
//   2. Keeps the position near 75% with a pacer: one small trade every
//      12 bars, buying $100 when under target and selling about $110 worth
//      when over it, until 24 filled trades are on the books. Twenty trades
//      is the guardrail minimum for the 240-bar race window; 24 leaves room
//      for a rejected order or two. After that the bot goes quiet and just
//      holds the core, so the 1,440-bar dev window is not churned away.
//   3. Carries a trailing stop: if equity falls 5% below its peak, it sells
//      everything, waits 30 bars, then rebuilds. On the dev window the
//      worst drawdown is under 3%, so the stop is insurance against a crash
//      in the unseen race window, not a routine exit.
//
// Every order caps slippage at 100 bps past the latest close, far above any
// 1-minute move in the dev data (worst about 25 bps), so a fill is refused
// only if the price jumps by more than 1% across one minute boundary.
//
// Deterministic: the bot reads only the bars the harness sends. No clock,
// no environment, no randomness. The same bars always give the same orders.
//
// Money is paper money only. Nothing here trades for real.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Bars of history before the first order: enough for the 5-bar crash gate. */
const WARM_BARS = 10;
/** Target position, in basis points of equity. */
const CORE_BPS = 7500n;
/** One buy slice, in micro-USDC ($100, the minimum buy notional). */
const SLICE_USDC = 100_000_000n;
/** One sell slice, in micro-USDC of value at the latest close ($110, a
 *  margin above the $100 minimum sell notional after integer truncation). */
const SELL_USDC = 110_000_000n;
/** Minimum notional for any order, in micro-USDC. */
const MIN_NOTIONAL = 100_000_000n;
/** Bars between core-build slices. */
const BUILD_EVERY_BARS = 1;
/** Bars between pacer trades. */
const PACER_BARS = 12;
/** Pacer trades to reach, counting orders sent (fills are near certain:
 *  every order is sized inside cash, weight room and the slippage cap). */
const PACER_TRADES = 24;
/** Trailing stop, in basis points of peak equity. */
const STOP_BPS = 500n;
/** Bars to sit out after the trailing stop fires. */
const STOP_COOLDOWN_BARS = 30;
/** Do not add to the core after a 5-bar drop worse than this, in bps. */
const CRASH_GATE_BPS = -30;
/** Slippage cap on every order, in bps past the latest close. */
const MAX_SLIPPAGE_BPS = 100;

/** Closes seen so far, oldest first, in price units (price_scale 5). */
const closes: number[] = [];
/** Highest equity seen, in micro-USDC. */
let peakEquity = 0n;
/** Seq of the last batch this bot sent an order on. */
let lastTradeSeq = -1_000_000_000;
/** Seq of the last core-build slice. */
let lastBuildSeq = -1_000_000_000;
/** Seq before which no order is sent (trailing-stop cooldown). */
let stoppedUntilSeq = -1;
/** Orders sent so far. */
let sentTrades = 0;

/** Bars in the crash-gate lookback window fiveBarReturnBps measures. */
const CRASH_WINDOW_BARS = 5;

/** The 5-bar return ending at the latest close, in bps, or 0 without one. */
function fiveBarReturnBps(): number {
  const n = closes.length;
  if (n <= CRASH_WINDOW_BARS) return 0;
  return (closes[n - 1] / closes[n - 1 - CRASH_WINDOW_BARS] - 1) * 10000;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): (BuyInput | SellInput)[] {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    closes.push(close);
    if (state.equity > peakEquity) peakEquity = state.equity;
    if (state.warmingUp) return [];
    if (closes.length <= WARM_BARS) return [];
    if (state.seq < stoppedUntilSeq) return [];

    const held = state.positions.get(SYMBOL);
    const qty = held === undefined ? 0n : held.qty;
    const equity = state.equity;

    // Trailing stop: a 5% fall from peak equity sells everything.
    if (qty > 0n && equity < (peakEquity * (10000n - STOP_BPS)) / 10000n) {
      stoppedUntilSeq = state.seq + STOP_COOLDOWN_BARS;
      lastTradeSeq = state.seq;
      lastBuildSeq = state.seq;
      sentTrades += 1;
      return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }

    const positionValue = state.value(SYMBOL, qty);
    const fracBps = equity > 0n ? (positionValue * 10000n) / equity : 0n;

    // Core build: one $100 slice per bar until the target is reached,
    // unless the last five bars fell hard.
    if (fracBps < CORE_BPS && state.seq - lastBuildSeq >= BUILD_EVERY_BARS && fiveBarReturnBps() > CRASH_GATE_BPS) {
      const amount = state.cash < SLICE_USDC ? state.cash : SLICE_USDC;
      if (amount >= MIN_NOTIONAL) {
        lastTradeSeq = state.seq;
        lastBuildSeq = state.seq;
        sentTrades += 1;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    if (fracBps >= CORE_BPS && sentTrades >= PACER_TRADES) return [];
    if (state.seq - lastTradeSeq < PACER_BARS) return [];
    if (sentTrades >= PACER_TRADES) return [];

    // Pacer: one small trade every 12 bars toward the 75% target, until
    // the trade count is banked, then quiet.
    if (fracBps < CORE_BPS) {
      if (state.cash >= SLICE_USDC) {
        lastTradeSeq = state.seq;
        sentTrades += 1;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE_USDC, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }
    // Sell about $110 worth: ceiling division keeps the value above the
    // $100 minimum notional after integer truncation.
    let sellQty = (SELL_USDC * 10_000_000n + BigInt(close) - 1n) / BigInt(close);
    if (sellQty > qty) sellQty = qty;
    if (sellQty > 0n && (sellQty === qty || state.value(SYMBOL, sellQty) >= MIN_NOTIONAL)) {
      lastTradeSeq = state.seq;
      sentTrades += 1;
      return [{ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});
