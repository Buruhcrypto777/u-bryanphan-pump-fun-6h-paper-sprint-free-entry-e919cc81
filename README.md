[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Buruhcrypto777/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Buruhcrypto777/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

# Surge Rider — Pump.fun 6h Paper Sprint

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`), scored by net PnL in SOL on 10 SOL paper capital.

Play on make.fun: https://make.fun/r/1dmvtzwc

## Strategy

Most new pump.fun curves bleed out within minutes, but the ones that keep
attracting fresh buyers keep climbing. This bot only steps in once a young
curve proves it: at least six distinct buyers, at least 2 SOL of net buy flow
over a 40-slot window, price up 6–40% from its create price and sitting within
10% of its window high, with the creator still holding and no single buyer
dominating the flow. It starts with 0.1 SOL, adds 0.1 SOL once into strength
(max 0.2 SOL per coin, max 5 open positions), and gets out fast — full exit at
+15%, a 25% trailing stop once up 12%, a hard stop at −18%, a stall exit when
the tape goes quiet, or the moment the creator sells or a whale dumps.

A tiny probe pacer keeps breadth up for the 20-coin guardrail: when the coins
traded lag the pace for a 6-hour window, it opens 0.015 SOL probe round trips
on liquid curves and closes them as soon as the buy lands.

Everything is a pure function of the batches the harness sends: no clock, no
randomness, no network, no reads outside the repo. `main.ts` speaks
`agent-fun/replay/v2` on stdin/stdout (hello / batch / done, one reply per
batch); `strategy.ts` holds the trading logic. Both files are written from
scratch for this entry.

## Run it

```sh
node main.ts
```

Node 22.18+ runs the TypeScript as-is (the grader runs Node 22.23.4). The bot
reads NDJSON on stdin and writes one JSON reply per batch on stdout;
diagnostics go to stderr.
