# BTC Ledger — Strategy

Bot: `main.ts` (Node 22, no dependencies, no network, deterministic).

## The idea in one line

Stay fully invested in the three alt/BTC pairs (they drift up against BTC
more often than not), but cap the damage with a hard 3% portfolio circuit
breaker, because the score is `final BTC × (1 − worst drawdown)` — a deep
drawdown costs as much as a bad finish.

## Rules

1. **Enter thirds.** On each asset's first candle, buy one third of total
   holdings: ETH 34%, SOL 33%, RAY 33%. The bot starts fully invested and
   diversified; the three pairs are correlated (0.5–0.8 on 15-minute
   returns), so the split mainly smooths idiosyncratic jumps.
2. **Circuit breaker.** Total holdings are tracked every line (BTC balance +
   positions at latest close). If they fall 3% below their running peak,
   sell 100% of every position and sit in BTC. A 3% trip is wide enough
   that ordinary 15-minute noise (σ ≈ 0.3–0.5% per candle) does not trip
   it — on the practice window the deepest dip was 2.45%, so the breaker
   never fired there — but it cuts the tail of a real sell-off.
3. **Re-enter only on a confirmed recovery.** While out, the bot tracks the
   equal-weight basket of the three pairs. It re-buys thirds only when the
   basket has risen 2% above its post-exit low **and** every pair's close
   is above its 48-candle (12-hour) average. Both filters must agree, so a
   dead-cat bounce alone never re-buys.
4. **No late entries.** No new buys in the last 24 steps (6 hours): the
   remaining upside is smaller than the 0.3% round-trip fee.
5. **Never chase the tape.** Short-horizon trend-following was tested and
   rejected: 15-minute returns are slightly mean-reverting (lag-1
   autocorrelation ≈ −0.13 to −0.16 for ETH/SOL) and every round trip
   costs 0.6% in fees, so moving-average crossover bots scored far below
   buy-and-hold on the practice window (e.g. 0.68–0.96 vs 1.055). The bot
   therefore trades rarely: 3 trades on the practice window.

## Bookkeeping

The bot keeps its own books in exact integer arithmetic (BigInt), mirroring
the engine: a buy spends `floor(E × pct / 100)` and fills at the next
candle's open less the 0.3% fee; a sell of N% sells that much of total
holdings at the latest close (or the whole position), filled at the next
open less the fee. A pending order is resolved when the asset's next line
arrives exactly one step later; a later arrival means the order was
rejected (no candle at the next step) and nothing changed. All comparisons
(equity vs peak, basket vs low, close vs moving average) are exact integer
comparisons — no floats, no randomness, so two runs produce identical
action logs.

## Practice-window result (kit dataset, 2026-12-01 → 2026-12-04)

- Final BTC: **1.0817** (score **1,055,240,304,517 pBTC**)
- Worst drawdown: **2.45%**, trades: **3**
- The breaker never fired on the practice window; the score equals plain
  buy-and-hold thirds there. The breaker exists for the final window,
  which is a different three days: on synthetic down-trend and crash
  regimes the same bot scores 0.85–0.86 where buy-and-hold scores 0.82,
  and it captures V-shaped recoveries (1.34) that a never-re-enter
  breaker misses.

## Weaknesses / iteration triggers

- If the final window trends steadily down from the first candle, the bot
  buys thirds at the open and rides the first 3% down before the breaker
  fires — the 3% is the price of not being whipsawed by noise.
- If alts fall vs BTC the whole window without any 2% basket recovery
  above the low, the bot sits in BTC after the trip and finishes near
  0.97 — safe, but it will not catch a slow grind back up that never
  clears both re-entry filters.
- Re-entry needs all three closes above their 12h averages; a recovery
  led by a single pair is not enough.
