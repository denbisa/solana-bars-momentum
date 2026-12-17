# Solana Bars Momentum

[![make.fun bounty](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/denbisa/solana-bars-momentum/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/denbisa/solana-bars-momentum/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)

Entry for the [make.fun](https://make.fun) contest
[Free Solana Hourly Bars Sprint: 72h Net PnL](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e):
a deterministic hourly trading bot on the `solana-bars-1h` replay harness,
scored on net PnL over a 72-hour forward window against the house
buy-and-hold baseline.

## Approach

Slow cross-sectional momentum with a breadth risk-off switch. Local replay
on the kit's dev window showed churn is the main cost, so the bot trades
rarely and deliberately:

- Bar 0 deploys only 30% into the three lowest-beta symbols (SOL, WETH,
  JITOSOL) instead of replicating buy-and-hold minus fees.
- Every 12 bars it ranks the universe by trailing 24-bar return (6-bar
  return as a small tie-breaker) and holds the top 4 at equal weight.
- When the median 24-bar return is negative, gross exposure drops to 35%;
  otherwise it runs at 100%, concentrated in the strongest names.
- Rebalancing uses a 1%-of-equity dead band; sells go first and buys
  funded by their proceeds follow on the next bar.

No clock, no randomness, no network: identical input, identical orders.

Licensed MIT; see `LICENSE`.
