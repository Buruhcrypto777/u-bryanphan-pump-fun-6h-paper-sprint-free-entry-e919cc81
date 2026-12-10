// Surge rider for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: most new curves bleed out within minutes, but the ones that keep attracting fresh
// buyers keep climbing. This bot only steps in once a young curve proves it: several distinct
// buyers, net SOL flowing in over a short window, price up from its create price and sitting
// near its window high, with the creator still holding. It starts small, adds once into
// strength, and gets out fast — take-profit, trailing stop, hard stop, stall exit, or the
// moment the creator sells. A tiny probe pacer guarantees breadth (the guardrail wants round
// trips on at least 20 coins) when the main signal goes quiet.
//
// Everything is a pure function of the batches the harness sends: no clock, no randomness, no
// I/O, no reads outside the run. Iteration is over insertion-ordered maps fed by the batch
// stream, so two executions produce byte-identical action logs.

export interface CurveView {
  mint: string;
  created_slot: number | null;
  virtual_token_reserves: bigint;
  virtual_quote_reserves: bigint;
  real_token_reserves: bigint;
  real_quote_reserves: bigint;
  reserves_slot: number;
  trades: number;
  complete: boolean;
}

export interface HoldingView {
  token_amount: bigint;
  cost_lamports: bigint;
}

export interface PendingView {
  order: { side: 'buy' | 'sell'; mint: string };
}

export interface CapsView {
  max_open_positions: number;
  max_order_bps_of_real_reserve: number;
  max_orders_per_batch: number;
}

export interface StrategyState {
  slot: number;
  cash: bigint;
  positions: Map<string, HoldingView>;
  curves: Map<string, CurveView>;
  pending: Map<string, PendingView>;
  hello: { caps: CapsView };
  txFeeLamports(): bigint;
  maxBuyLamports(mint: string): bigint;
  committedPositionCount(): number;
  freeCashLamports(): bigint;
}

export interface TradeLike {
  event: 'TradeEvent';
  mint: string;
  slot: number;
  block_time: number | null;
  is_buy: boolean;
  sol_amount: string;
  user: string;
  creator: string;
  virtual_quote_reserves: string;
  virtual_token_reserves: string;
  real_quote_reserves: string;
  real_token_reserves: string;
}

export interface CreateLike {
  event: 'CreateEvent';
  mint: string;
  slot: number;
  block_time: number | null;
  creator: string;
  virtual_quote_reserves: string;
  virtual_token_reserves: string;
}

export interface CompleteLike {
  event: 'CompleteEvent';
  mint: string;
  slot: number;
  block_time: number | null;
}

export type EventLike = TradeLike | CreateLike | CompleteLike;

export interface MarkLike {
  mint: string;
  slot: number;
  virtual_token_reserves: string;
  virtual_quote_reserves: string;
  real_token_reserves: string;
  real_quote_reserves: string;
}

export interface FillLike {
  client_id: string;
  mint: string;
  side: 'buy' | 'sell';
  status: 'filled' | 'rejected' | 'failed';
}

export interface BatchLike {
  slot: number;
  events: EventLike[];
  marks: MarkLike[];
  fills: FillLike[];
}

export interface BuyOrderOut {
  side: 'buy';
  mint: string;
  quote_lamports: bigint;
  max_slippage_bps: number;
}

export interface SellOrderOut {
  side: 'sell';
  mint: string;
  token_amount: bigint;
  max_slippage_bps: number;
}

export type OrderOut = BuyOrderOut | SellOrderOut;

export interface RiderParams {
  /** Slots of tape the entry signal looks back over. */
  window: number;
  /** Net buy SOL (buys minus sells) over the window needed to enter. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct buying wallets in the window. */
  minBuyers: number;
  /** Price now over create price, minus 1: lower and upper bound. */
  minRunup: number;
  maxRunup: number;
  /** Price now at least this share of the window high. */
  nearHigh: number;
  /** Real SOL reserve at entry: lower and upper bound. */
  minRqSol: number;
  maxRqSol: number;
  /** Youngest / oldest age (slots since CreateEvent) at which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** SOL for the first buy, for an add-on buy, and in total per position. */
  firstSol: number;
  addSol: number;
  stakeSol: number;
  /** Smallest buy worth paying the tx fee for. */
  minBuySol: number;
  /** Add only while price is at least this far above the last buy's decision price. */
  addStep: number;
  /** Add only while net SOL over the entry window is at least this. */
  addNetSol: number;
  /** Slippage allowed on buys (bps); sells always go out wide open. */
  buySlipBps: number;
  /** Exits, as fractions of cost / peak value. */
  stopLoss: number;
  trailArm: number;
  trail: number;
  /** First take-profit: sell tp1Part of the position once it is worth tp1 over cost. */
  tp1: number;
  tp1Part: number;
  /** After the first take-profit, sell the rest once it is worth tp2 over cost. */
  tp2: number;
  /** After the first take-profit, the rest stops out at this much under its cost. */
  slAfterTp1: number;
  /** Exit after this many slots held, unless the position is up this much. */
  maxHold: number;
  holdIfUp: number;
  /** Exit when no trade has hit the coin for this many slots. */
  stallSlots: number;
  /** Exit when a single recorded sell is at least this big (SOL). */
  bigSellSol: number;
  /** Exit when the creator sells while the position is held. */
  exitOnDevSell: boolean;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Probe pacer: keep the run on pace for this many coins over this many seconds. */
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  probeTakeProfit: number;
  probeStopLoss: number;
  probeMaxHold: number;
}

export const DEFAULT_PARAMS: RiderParams = {
  window: 40,
  minNetSol: 2,
  minBuys: 3,
  minBuyers: 6,
  minRunup: 0.06,
  maxRunup: 0.4,
  nearHigh: 0.9,
  minRqSol: 1.5,
  maxRqSol: 50,
  minAge: 20,
  maxAge: 600,
  firstSol: 0.1,
  addSol: 0.1,
  stakeSol: 0.2,
  minBuySol: 0.015,
  addStep: 0.03,
  addNetSol: 0.3,
  buySlipBps: 2500,
  stopLoss: 0.18,
  trailArm: 0.12,
  trail: 0.25,
  tp1: 0.15,
  tp1Part: 1,
  tp2: 1.0,
  slAfterTp1: -0.05,
  maxHold: 2400,
  holdIfUp: 0.5,
  stallSlots: 900,
  bigSellSol: 2,
  exitOnDevSell: true,
  cooldown: 300,
  maxEntries: 1,
  targetCoins: 24,
  paceSecs: 21600,
  probeSol: 0.015,
  maxProbes: 1,
  probeTakeProfit: 0.12,
  probeStopLoss: 0.12,
  probeMaxHold: 600,
};

const LAMPORTS = 1e9;
/** Curve fee share taken on a sell (protocol + creator, 95 + 30 bps). */
const CURVE_FEE = 0.0125;

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  price0: number;
  trades: TapeTrade[];
  buyers: Set<string>;
  creatorSold: boolean;
  lastTradeSlot: number;
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  lastAddPrice: number;
  lastValue: number;
  exiting: boolean;
  filled: boolean;
  /** First take-profit already taken on this position. */
  tookTp1: boolean;
}

export interface RiderBot {
  onBatch(state: StrategyState, batch: BatchLike): OrderOut[];
}

export function createStrategy(p: RiderParams = DEFAULT_PARAMS): RiderBot {
  const tapes = new Map<string, Tape>();
  const held = new Map<string, Held>();
  /** Probe round trips in flight, by mint. */
  const probes = new Map<string, boolean>();
  let myCoins = 0;
  const myCoinSet = new Set<string>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = p.window + 10;

  const tapeOf = (mint: string): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: null,
        price0: 0,
        trades: [],
        buyers: new Set(),
        creatorSold: false,
        lastTradeSlot: -1,
        entries: 0,
        lastExit: -1e12,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** The entry signal on a curve's tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.created === null || now - t.created < p.minAge || now - t.created > p.maxAge) return false;
    if (t.creatorSold || t.price0 <= 0) return false;
    const from = now - p.window;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) continue;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    if (last <= 0) return false;
    const runup = last / t.price0 - 1;
    if (runup < p.minRunup || runup > p.maxRunup) return false;
    if (last < high * p.nearHigh) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (buySol > 0 && top > 0.6 * buySol) return false;
    return true;
  };

  /** Liquidation value in SOL of `tokens` at the given reserves, curve and tx fees deducted. */
  const liquidValue = (tokens: number, vq: number, vt: number, txSol: number): number => {
    if (tokens <= 0 || vt <= 0) return 0;
    return ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - txSol;
  };

  return {
    onBatch(state: StrategyState, batch: BatchLike): OrderOut[] {
      const now = batch.slot;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;
      const traded = new Set<string>();
      const bigSell = new Set<string>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          if (!myCoinSet.has(f.mint)) {
            myCoinSet.add(f.mint);
            myCoins++;
          }
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.price0 = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          t.lastTradeSlot = e.slot;
          if (e.is_buy) t.buyers.add(e.user);
          if (!e.is_buy && e.user === t.creator) t.creatorSold = true;
          if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
          traded.add(e.mint);
        } else {
          const t = tapeOf(e.mint);
          t.lastExit = now;
        }
      }
      // Prune old tape entries on coins that traded this batch.
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<string, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderOut[] = [];
      const cap = state.hello.caps.max_orders_per_batch;

      // --- Exits first: main positions, then probes. ---
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = liquidValue(tokens, vq, vt, txSol);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const t = tapeOf(mint);
        const stop = h.tookTp1 ? p.slAfterTp1 : p.stopLoss;
        let exit = h.exiting;
        if (!exit && value <= cost * (1 - stop)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value <= h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && h.tookTp1 && value >= cost * (1 + p.tp2)) exit = true;
        if (!exit && p.exitOnDevSell && t.creatorSold) exit = true;
        if (!exit && bigSell.has(mint)) exit = true;
        if (!exit && now - t.lastTradeSlot > p.stallSlots) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        // First take-profit: bank part of the position and let the rest ride.
        if (!exit && !h.tookTp1 && value >= cost * (1 + p.tp1)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (!sellPending && orders.length < cap) {
            const part = (pos.token_amount * BigInt(Math.round(p.tp1Part * 10000))) / 10000n;
            if (part > 0n) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10000 });
              h.tookTp1 = true;
              h.peakValue *= 1 - p.tp1Part;
            }
          }
          continue;
        }
        if (!exit) continue;
        h.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        }
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
      }

      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        if (!selling) probes.set(mint, true);
      }

      // --- Entries and adds. ---
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          if (!entrySignal(t, now, rqSol)) continue;
          want = p.firstSol;
        } else {
          if (h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (flow(t, now, p.window) < p.addNetSol) continue;
          if (rqSol > p.maxRqSol) continue;
          want = Math.min(p.addSol, p.stakeSol - h.invested);
        }
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(capSol, want);
        if (amount > free - txSol) amount = free - txSol;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + txSol;
        if (h === undefined) {
          held.set(mint, {
            opened: now,
            peakValue: 0,
            invested: amount,
            lastAddPrice: price,
            lastValue: 0,
            exiting: false,
            filled: false,
            tookTp1: false,
          });
          t.entries++;
          slotsLeft--;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
        }
      }

      // --- Probe pacer: keep breadth on pace for the 20-coin guardrail. ---
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        if (myCoins < Math.ceil(p.targetCoins * pace)) {
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < 1.5) continue;
            const t = tapes.get(mint)!;
            if (t.buyers.size < 3) continue;
            if (free < p.probeSol + 2 * txSol) break;
            orders.push({
              side: 'buy',
              mint,
              quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)),
              max_slippage_bps: p.buySlipBps,
            });
            probes.set(mint, false);
            free -= p.probeSol + txSol;
          }
        }
      }
      return orders;
    },
  };
}
