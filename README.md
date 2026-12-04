# BTC Ledger bot

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/hikmalalfatih/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/hikmalalfatih/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

Entry for ["BTC Ledger: Trade 14 Assets, Keep the Most BTC"](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
(`u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`).

- `main.ts` — the bot (Node 22, no dependencies). Reads one JSON candle per
  line on stdin, answers each with one decision line on stdout.
- `STRATEGY.md` — how it decides.
- `LICENSE` — MIT.

Strategy in short: buy thirds of ETH/SOL/RAY at the open; a 3% portfolio
circuit breaker sells everything to BTC; re-enter only on a confirmed
recovery (basket +2% off its post-exit low and every close above its 12h
average); no new entries in the last 6 hours.

## Local grading (from the kit directory)

```sh
node cli/makefun.mjs grade-local --kit . --bot ~/workspace/makefun/btc-ledger/entry --driver docker
```

Practice window (2026-12-01 → 2026-12-04): score **1,055,240,304,517 pBTC**
(final 1.0817 BTC, worst drawdown 2.45%, 3 trades).
