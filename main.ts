// BTC Ledger bot — "thirds + 3% circuit breaker".
//
// Strategy (see STRATEGY.md for the full reasoning):
//   1. On each asset's first candle, buy one third of total holdings in it
//      (ETH 34%, SOL 33%, RAY 33%), so the bot starts fully invested and
//      diversified across the three alt/BTC pairs.
//   2. Track total holdings (BTC balance + positions at latest close). If they
//      fall 3% below their running peak, sell every position (circuit breaker:
//      move to BTC) to cap the worst drawdown, which the score multiplies in.
//   3. While out, watch the equal-weight basket of the three pairs. Re-enter
//      with thirds only once the basket has recovered 2% above its post-exit
//      low AND every pair's close is above its 48-candle (12h) average —
//      both filters must agree, so a dead-cat bounce alone never re-buys.
//   4. No new entries in the last 24 steps (6h): the remaining upside is
//      smaller than the round-trip fee.
//
// The bot keeps its own books with exact integer (BigInt) arithmetic, mirroring
// the house engine's rules: a buy spends floor(E * pct / 100) and fills at the
// next candle's open less the 0.3% fee; a sell of N% sells that much of total
// holdings at the latest close (or the whole position), filled at the next
// open less the fee. A pending order is resolved when the asset's next line
// arrives exactly one step later; if it arrives later, the order was rejected
// (no candle at the next step) and nothing changed. Because the harness sends
// one line per asset per step in the order ETH, SOL, RAY, a fill for another
// asset can only be observed when that asset's own next line arrives; the
// books therefore lag the engine by at most one line for the other assets.
// That lag is far below the 3% trip threshold, so it cannot cause a spurious
// trip, and it never affects trade sizing: buys are only ever placed on
// steps with no pending fills (entry and re-entry), and sells are always
// 100% of the position.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON object per line in on stdin,
// exactly one decision object per line out on stdout, then stdin closes and
// the program exits. Deterministic: no randomness, no time, no network, no
// environment reads. All comparisons are exact BigInt comparisons.

const STEP_MS = 15 * 60_000;
const TOTAL_STEPS = 288;
const NO_ENTRY_TAIL = 24; // last 6h: no new entries
const START_PBTC = 1_000_000_000_000n; // 1 BTC in pBTC
const SCALE = 1_000_000_000_000n; // pBTC per BTC / per whole unit
const FEE_NUM = 9_970n;
const FEE_DEN = 10_000n;
const ASSETS = ['ETH', 'SOL', 'RAY'] as const;
type Asset = (typeof ASSETS)[number];
const THIRD_PCT: Record<Asset, number> = { ETH: 34, SOL: 33, RAY: 33 };
const SMA_LEN = 48; // 12h average for the re-entry trend filter
const TRIP_NUM = 97n; // trip when equity < peak * 97/100
const TRIP_DEN = 100n;
const REENTRY_NUM = 102n; // re-enter when basket > low * 102/100
const REENTRY_DEN = 100n;

const HOLD = '{"action":"hold"}\n';

function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price) / SCALE;
}

interface Pending {
  side: 'buy' | 'sell';
  spend: bigint; // buy: pBTC committed; sell: 0
  qty: bigint; // sell: units to sell (1e-12 units); buy: 0
  t: number; // t of the line the order was decided on
}

interface AssetState {
  closes: bigint[]; // closes seen, oldest first
  pos: bigint; // units held, in 1e-12 units
  pending: Pending | null;
  entered: boolean; // initial third bought
}

class LedgerBot {
  private balance: bigint = START_PBTC;
  private readonly assets = new Map<Asset, AssetState>();
  private firstT: number | null = null;
  private peak: bigint = START_PBTC;
  private tripped = false;
  private basketLow: bigint | null = null; // basket scaled by common denominator
  private basketLowDen: bigint | null = null;
  private reenterPending = new Set<Asset>();
  private reenterStep = -1;

  private state(a: Asset): AssetState {
    let s = this.assets.get(a);
    if (s === undefined) {
      s = { closes: [], pos: 0n, pending: null, entered: false };
      this.assets.set(a, s);
    }
    return s;
  }

  private latestClose(a: Asset): bigint | null {
    const cs = this.state(a).closes;
    return cs.length === 0 ? null : cs[cs.length - 1];
  }

  /** Total holdings: BTC balance + every position at its latest close. */
  private equity(): bigint {
    let e = this.balance;
    for (const a of ASSETS) {
      const c = this.latestClose(a);
      if (c !== null) e += valueOf(this.state(a).pos, c);
    }
    return e;
  }

  /** pBTC the engine would still hold back for pending buys (spend not yet taken). */
  private pendingBuySpend(): bigint {
    let s = 0n;
    for (const a of ASSETS) {
      const p = this.state(a).pending;
      if (p !== null && p.side === 'buy') s += p.spend;
    }
    return s;
  }

  /**
   * Equal-weight basket index, scaled by the common denominator
   * (first closes' product) so the value is an exact integer:
   * basket = sum over assets of close / firstClose.
   * Returns [numerator, denominator]; null when no asset has a close yet.
   */
  private basket(): [bigint, bigint] | null {
    let den = 1n;
    const firsts: bigint[] = [];
    for (const a of ASSETS) {
      const cs = this.state(a).closes;
      if (cs.length === 0) return null;
      firsts.push(cs[0]);
      den *= cs[0];
    }
    let num = 0n;
    for (let i = 0; i < ASSETS.length; i++) {
      const c = this.latestClose(ASSETS[i]) as bigint;
      num += c * (den / firsts[i]);
    }
    return [num, den];
  }

  private smaAbove(a: Asset): boolean {
    const cs = this.state(a).closes;
    if (cs.length < SMA_LEN) return false;
    let sum = 0n;
    for (let i = cs.length - SMA_LEN; i < cs.length; i++) sum += cs[i];
    const close = cs[cs.length - 1];
    return close * BigInt(SMA_LEN) > sum;
  }

  /** Resolve the pending order for this asset, if its next candle has arrived. */
  private resolvePending(a: Asset, t: number, open: bigint): void {
    const s = this.state(a);
    const p = s.pending;
    if (p === null) return;
    s.pending = null;
    if (t !== p.t + STEP_MS) return; // no candle at the next step: rejected
    if (p.side === 'buy') {
      const qty = ((p.spend * FEE_NUM) / FEE_DEN) * SCALE / open;
      if (qty === 0n) return; // zero-qty fill: rejected, takes no BTC
      this.balance -= p.spend;
      s.pos += qty;
    } else {
      const q = p.qty < s.pos ? p.qty : s.pos;
      if (q === 0n) return; // nothing to sell: rejected
      this.balance += (valueOf(q, open) * FEE_NUM) / FEE_DEN;
      s.pos -= q;
    }
  }

  private buy(a: Asset, pct: number, t: number): string {
    const s = this.state(a);
    const e = this.equity();
    const spend = (e * BigInt(pct)) / 100n;
    if (spend <= 0n) return HOLD;
    if (spend > this.balance - this.pendingBuySpend()) return HOLD; // would be rejected
    s.pending = { side: 'buy', spend, qty: 0n, t };
    return `{"action":"buy","pct":${pct}}\n`;
  }

  private sellAll(a: Asset, t: number): string {
    const s = this.state(a);
    if (s.pos === 0n) return HOLD;
    const close = this.latestClose(a) as bigint;
    const e = this.equity();
    const qty = ((e * 100n) / 100n) * SCALE / close; // 100% of holdings, capped at fill
    s.pending = { side: 'sell', spend: 0n, qty, t };
    return '{"action":"sell","pct":100}\n';
  }

  decide(line: string): string {
    let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
    try {
      c = JSON.parse(line);
    } catch {
      return HOLD;
    }
    if (c === null || typeof c !== 'object') return HOLD;
    const { asset, t, open, close } = c;
    if (
      typeof asset !== 'string' ||
      !ASSETS.includes(asset as Asset) ||
      !Number.isSafeInteger(t) ||
      typeof open !== 'string' ||
      typeof close !== 'string' ||
      !/^[0-9]{1,20}$/.test(open) ||
      !/^[0-9]{1,20}$/.test(close)
    ) {
      return HOLD;
    }
    const a = asset as Asset;
    const s = this.state(a);
    if (this.firstT === null) this.firstT = t as number;
    const step = Math.round(((t as number) - (this.firstT as number)) / STEP_MS);
    const o = BigInt(open);
    const k = BigInt(close);

    this.resolvePending(a, t as number, o);
    s.closes.push(k);

    // 1. Initial entry: one third per asset on its first candle.
    if (!s.entered && !this.tripped) {
      s.entered = true;
      return this.buy(a, THIRD_PCT[a], t as number);
    }

    // A re-entry triggered on another asset's line of this step (or the
    // previous step, when this asset's line came first): buy its third now.
    if (this.reenterPending.has(a)) {
      if (step > this.reenterStep + 4) {
        this.reenterPending.clear();
      } else if (s.pos === 0n) {
        this.reenterPending.delete(a);
        return this.buy(a, THIRD_PCT[a], t as number);
      } else {
        this.reenterPending.delete(a);
      }
    }

    const eq = this.equity();

    if (!this.tripped) {
      // 2. Circuit breaker: 3% below the running equity peak -> sell all.
      if (eq > this.peak) this.peak = eq;
      if (eq * TRIP_DEN < this.peak * TRIP_NUM) {
        this.tripped = true;
        const b = this.basket();
        if (b !== null) {
          this.basketLow = b[0];
          this.basketLowDen = b[1];
        }
        return this.sellAll(a, t as number);
      }
      return HOLD;
    }

    // 3. Tripped: still holding something (trip fired on another asset's line
    // this step, or a sell has not filled yet) -> keep selling.
    if (s.pos > 0n) return this.sellAll(a, t as number);

    // 4. While out: track the basket low; re-enter only on a real recovery.
    const b = this.basket();
    if (b !== null) {
      if (this.basketLow === null || this.basketLowDen === null) {
        this.basketLow = b[0];
        this.basketLowDen = b[1];
      } else {
        // Compare baskets on a common denominator.
        const lowScaled = this.basketLow * b[1];
        const nowScaled = b[0] * this.basketLowDen;
        if (nowScaled < lowScaled) {
          this.basketLow = b[0];
          this.basketLowDen = b[1];
        }
      }
    }
    if (step >= TOTAL_STEPS - NO_ENTRY_TAIL) return HOLD;
    if (b !== null && this.basketLow !== null && this.basketLowDen !== null) {
      const recovered =
        b[0] * this.basketLowDen * REENTRY_DEN > this.basketLow * b[1] * REENTRY_NUM;
      if (recovered && ASSETS.every((x) => this.smaAbove(x))) {
        this.tripped = false;
        this.reenterStep = step;
        this.peak = eq;
        this.basketLow = null;
        this.basketLowDen = null;
        this.reenterPending = new Set<Asset>(ASSETS);
        this.reenterPending.delete(a);
        return this.buy(a, THIRD_PCT[a], t as number);
      }
    }
    return HOLD;
  }
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

const bot = new LedgerBot();
for await (const line of stdinLines()) {
  const out = bot.decide(line);
  if (!process.stdout.write(out)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
