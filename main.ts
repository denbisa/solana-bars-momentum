// Free Solana Hourly Bars Sprint entry: slow cross-sectional momentum with a
// breadth risk-off switch, built for a 72-bar forward window scored on net PnL
// against an equal-weight buy-and-hold baseline.
//
// Design (from local replay on the kit's dev window; churn was the main cost):
//   - Bar 0: deploy only 30% into the three lowest-beta symbols (SOL, WETH,
//     JITOSOL). Full immediate deployment just replicates buy-and-hold minus
//     fees; staying in cash forfeits an up window. 30% is the compromise.
//   - Every 12 bars: rank all symbols by trailing 24-bar return (6-bar return
//     as a small tie-breaker), hold the top 4 at equal weight (25% cap each).
//   - Breadth switch: when the median 24-bar return across the universe is
//     negative, gross exposure drops to 35%; otherwise it is 100%, so an up
//     window is ridden concentrated in the strongest names, which is how this
//     beats an equal-weight baseline rather than merely tracking it.
//   - Rebalancing resizes toward target weights with a 1%-of-equity dead
//     band, which keeps trade count comfortably above the 8-trade guardrail
//     without paying fees on noise. Sells go first; buys that need the
//     proceeds are sent on the next bar once the cash has landed.
//   - Fully deterministic: no clock, no randomness, no environment reads.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const STABLE = ['SOL', 'WETH', 'JITOSOL'];
const INIT_GROSS_BPS = 3000;
const TOP_N = 4;
const REBALANCE_EVERY = 12;
const LOOKBACK = 24;
const RISK_OFF_GROSS_BPS = 3500;
const FULL_GROSS_BPS = 10000;
const DEAD_BAND_BPS = 100n;
const MAX_SLIPPAGE_BPS = 300;

/** Latest close of every symbol per batch, as floats in USDC. */
const history = new Map<string, number[]>();
/** Target weights (bps of equity) whose buys still need a follow-up bar. */
let pending: Map<string, number> | null = null;
let started = false;

function price(state: BarsState, symbol: string): number | null {
  const close = state.close(symbol);
  const meta = state.symbols.get(symbol);
  if (close === null || meta === undefined) return null;
  return Number(close) / 10 ** meta.price_scale;
}

function trailingReturn(symbol: string, bars: number): number | null {
  const h = history.get(symbol);
  if (h === undefined || h.length <= bars) return null;
  const then = h[h.length - 1 - bars]!;
  return then > 0 ? h[h.length - 1]! / then - 1 : null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Orders moving the book toward target weights; sells now, buys with cash on hand. */
function towardTarget(state: BarsState, target: Map<string, number>): OrderInput[] {
  const orders: OrderInput[] = [];
  const deadBand = (state.equity * DEAD_BAND_BPS) / 10000n;
  let cash = state.cash;
  for (const [symbol, position] of state.positions) {
    const want = (state.equity * BigInt(target.get(symbol) ?? 0)) / 10000n;
    const value = state.value(symbol, position.qty);
    if (value - want > deadBand && value > 0n) {
      const excessBps = ((value - want) * 10000n) / value;
      const qty = excessBps >= 9900n ? position.qty : (position.qty * excessBps) / 10000n;
      if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }
  for (const [symbol, weightBps] of target) {
    if (price(state, symbol) === null) continue;
    const want = (state.equity * BigInt(weightBps)) / 10000n;
    const held = state.positions.get(symbol);
    const value = held === undefined ? 0n : state.value(symbol, held.qty);
    const room = state.weightRoom(symbol);
    let spend = want - value;
    if (spend > room) spend = room;
    if (spend > cash) spend = cash;
    if (spend > deadBand && spend >= BigInt(state.hello.fees.min_notional_quote_units)) {
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= spend;
    }
  }
  return orders.slice(0, state.hello.caps.max_orders_per_bar);
}

function momentumTarget(state: BarsState): Map<string, number> | null {
  const scored: { symbol: string; score: number }[] = [];
  const breadth: number[] = [];
  for (const { symbol } of state.hello.symbols) {
    const slow = trailingReturn(symbol, LOOKBACK);
    if (slow === null) continue;
    breadth.push(slow);
    const fast = trailingReturn(symbol, 6) ?? 0;
    scored.push({ symbol, score: slow + 0.25 * fast });
  }
  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  const gross = median(breadth) < 0 ? RISK_OFF_GROSS_BPS : FULL_GROSS_BPS;
  const picks = scored.slice(0, TOP_N);
  const weight = Math.min(state.hello.caps.max_weight_bps, Math.floor(gross / picks.length));
  return new Map(picks.map((p) => [p.symbol, weight]));
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const p = price(state, symbol);
      const h = history.get(symbol) ?? [];
      if (p !== null) h.push(p);
      // Only the trailing LOOKBACK bars are ever read; cap the buffer so a
      // long warmup cannot grow memory without bound.
      if (h.length > LOOKBACK + 2) h.splice(0, h.length - (LOOKBACK + 2));
      history.set(symbol, h);
    }
    if (state.warmingUp) return [];
    const t = batch.seq - state.warmupBars;
    if (!started) {
      started = true;
      const names = STABLE.filter((s) => price(state, s) !== null);
      const fallback = state.hello.symbols.map((s) => s.symbol).filter((s) => price(state, s) !== null);
      const chosen = names.length > 0 ? names : fallback.slice(0, 3);
      const weight = Math.floor(INIT_GROSS_BPS / Math.max(1, chosen.length));
      return towardTarget(state, new Map(chosen.map((s) => [s, weight])));
    }
    if (pending !== null) {
      const target = pending;
      pending = null;
      return towardTarget(state, target);
    }
    if (t > 0 && t % REBALANCE_EVERY === 0) {
      const target = momentumTarget(state);
      if (target === null) return [];
      pending = target;
      return towardTarget(state, target);
    }
    return [];
  },
});
