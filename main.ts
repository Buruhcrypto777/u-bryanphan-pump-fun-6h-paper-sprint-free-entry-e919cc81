// Surge rider entrypoint: speaks agent-fun/replay/v2 on stdin/stdout and hands every batch
// to the strategy in strategy.ts.
//
// The wire is newline-delimited JSON: the harness sends one `hello`, then one `batch` per
// slot, then `done`. This file answers each batch with exactly one `reply` echoing its seq.
// It owns no strategy of its own: it keeps the account, the curves' latest reserves, and the
// orders still in flight current, validates what the strategy returns, and writes it out.
//
// Deterministic by construction: no clock, no randomness, no environment reads, no network.
// The only state is what the harness has sent so far.

import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';
import type { BatchLike, CurveView, OrderOut, StrategyState } from './strategy.ts';

const PROTOCOL = 'agent-fun/replay/v2';
const BPS = 10000n;
const PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

interface HelloMsg {
  type: 'hello';
  protocol: string;
  seed: string;
  universe: unknown;
  capital: { lamports: string };
  caps: {
    max_open_positions: number;
    max_order_bps_of_real_reserve: number;
    max_orders_per_batch: number;
    shorts: boolean;
    leverage: boolean;
  };
  latency_slots: number;
  fees: {
    protocol_bps_fallback: number;
    creator_bps_fallback: number;
    base_fee_lamports: string;
    priority_fee_lamports: string;
    failed_tx_bps: number;
  };
}

interface FillMsg {
  client_id: string;
  mint: string;
  side: 'buy' | 'sell';
  status: 'filled' | 'rejected' | 'failed';
}

interface BatchMsg {
  type: 'batch';
  seq: number;
  slot: number;
  events: BatchLike['events'];
  marks: BatchLike['marks'];
  fills: FillMsg[];
  account: { cash_lamports: string; positions: { mint: string; token_amount: string; cost_lamports: string }[] };
}

interface DoneMsg {
  type: 'done';
  seq: number;
  reason: string;
  account: { cash_lamports: string; positions: { mint: string; token_amount: string; cost_lamports: string }[] };
}

type HarnessMsg = HelloMsg | BatchMsg | DoneMsg;

/** The bot's view of the run, kept current from the harness messages. */
class RunnerState implements StrategyState {
  readonly hello: HelloMsg;
  slot = -1;
  cash: bigint;
  readonly positions = new Map<string, { token_amount: bigint; cost_lamports: bigint }>();
  readonly curves = new Map<string, CurveView>();
  readonly pending = new Map<string, { order: { side: 'buy' | 'sell'; mint: string; amount: bigint } }>();
  #nextId = 1;
  #usedIds = new Set<string>();

  constructor(hello: HelloMsg) {
    this.hello = hello;
    this.cash = BigInt(hello.capital.lamports);
  }

  txFeeLamports(): bigint {
    return BigInt(this.hello.fees.base_fee_lamports) + BigInt(this.hello.fees.priority_fee_lamports);
  }

  maxBuyLamports(mint: string): bigint {
    const c = this.curves.get(mint);
    if (c === undefined || c.complete) return 0n;
    return (c.real_quote_reserves * BigInt(this.hello.caps.max_order_bps_of_real_reserve)) / BPS;
  }

  committedPositionCount(): number {
    const mints = new Set<string>(this.positions.keys());
    for (const p of this.pending.values()) if (p.order.side === 'buy') mints.add(p.order.mint);
    return mints.size;
  }

  freeCashLamports(): bigint {
    const tx = this.txFeeLamports();
    let free = this.cash;
    for (const p of this.pending.values()) {
      free -= tx;
      if (p.order.side === 'buy') free -= p.order.amount;
    }
    return free;
  }

  freshClientId(): string {
    for (;;) {
      const id = `o${this.#nextId++}`;
      if (!this.#usedIds.has(id)) {
        this.#usedIds.add(id);
        return id;
      }
    }
  }

  noteSent(clientId: string, order: { side: 'buy' | 'sell'; mint: string; amount: bigint }): void {
    this.#usedIds.add(clientId);
    this.pending.set(clientId, { order });
  }

  applyBatch(batch: BatchMsg): void {
    this.slot = batch.slot;
    for (const f of batch.fills) this.pending.delete(f.client_id);
    this.cash = BigInt(batch.account.cash_lamports);
    this.positions.clear();
    for (const p of batch.account.positions) {
      const tokens = BigInt(p.token_amount);
      if (tokens > 0n) {
        this.positions.set(p.mint, { token_amount: tokens, cost_lamports: BigInt(p.cost_lamports) });
      }
    }
    for (const m of batch.marks) {
      const c = this.curves.get(m.mint);
      if (c !== undefined && m.slot < c.reserves_slot) continue;
      const curve = c ?? this.newCurve(m.mint, null, m.slot);
      curve.virtual_token_reserves = BigInt(m.virtual_token_reserves);
      curve.virtual_quote_reserves = BigInt(m.virtual_quote_reserves);
      curve.real_token_reserves = BigInt(m.real_token_reserves);
      curve.real_quote_reserves = BigInt(m.real_quote_reserves);
      curve.reserves_slot = m.slot;
    }
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const curve = this.newCurve(e.mint, e.slot, e.slot);
        curve.virtual_token_reserves = BigInt(e.virtual_token_reserves);
        curve.virtual_quote_reserves = BigInt(e.virtual_quote_reserves);
        curve.real_token_reserves = BigInt(e.real_token_reserves);
        curve.real_quote_reserves = 0n;
      } else if (e.event === 'TradeEvent') {
        const curve = this.curves.get(e.mint) ?? this.newCurve(e.mint, null, e.slot);
        curve.virtual_token_reserves = BigInt(e.virtual_token_reserves);
        curve.virtual_quote_reserves = BigInt(e.virtual_quote_reserves);
        curve.real_token_reserves = BigInt(e.real_token_reserves);
        curve.real_quote_reserves = BigInt(e.real_quote_reserves);
        curve.reserves_slot = e.slot;
        curve.trades += 1;
      } else {
        const curve = this.curves.get(e.mint) ?? this.newCurve(e.mint, null, e.slot);
        curve.complete = true;
      }
    }
  }

  private newCurve(mint: string, created: number | null, slot: number): CurveView {
    const curve: CurveView = {
      mint,
      created_slot: created,
      virtual_token_reserves: 0n,
      virtual_quote_reserves: 0n,
      real_token_reserves: 0n,
      real_quote_reserves: 0n,
      reserves_slot: slot,
      trades: 0,
      complete: false,
    };
    this.curves.set(mint, curve);
    return curve;
  }
}

function fail(message: string): never {
  throw new Error(message);
}

/** Check one strategy order and normalize it to wire form (amounts as decimal strings). */
function checkOrder(o: OrderOut): { side: 'buy' | 'sell'; mint: string; amount: bigint; amountText: string; max_slippage_bps: number } {
  if (typeof o !== 'object' || o === null) fail('order must be an object');
  if (o.side !== 'buy' && o.side !== 'sell') fail(`order side must be buy or sell, got ${String((o as { side?: unknown }).side)}`);
  if (typeof o.mint !== 'string' || !PUBKEY_RE.test(o.mint)) fail(`bad mint ${String(o.mint)}`);
  const amount = o.side === 'buy' ? o.quote_lamports : o.token_amount;
  if (typeof amount !== 'bigint' || amount < 0n || amount > 18446744073709551615n) fail('order amount must be a u64 bigint');
  if (!Number.isInteger(o.max_slippage_bps) || o.max_slippage_bps < 0 || o.max_slippage_bps > 10000) {
    fail(`max_slippage_bps must be an integer 0..10000, got ${String(o.max_slippage_bps)}`);
  }
  return { side: o.side, mint: o.mint, amount, amountText: amount.toString(), max_slippage_bps: o.max_slippage_bps };
}

/** Split stdin into lines without ever holding more than one line in memory twice. */
async function* readLines(input: NodeJS.ReadableStream): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buf = '';
  for await (const chunk of input as AsyncIterable<Buffer>) {
    buf += decoder.decode(chunk, { stream: true });
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      yield line.endsWith('\r') ? line.slice(0, -1) : line;
      nl = buf.indexOf('\n');
    }
  }
  buf += decoder.decode();
  if (buf.length > 0) yield buf.endsWith('\r') ? buf.slice(0, -1) : buf;
}

async function main(): Promise<void> {
  const strategy = createStrategy(DEFAULT_PARAMS);
  let state: RunnerState | null = null;
  let batches = 0;

  for await (const line of readLines(process.stdin)) {
    if (line.trim() === '') continue;
    let msg: HarnessMsg;
    try {
      msg = JSON.parse(line) as HarnessMsg;
    } catch {
      fail('harness line is not JSON');
    }
    if (msg.type === 'hello') {
      if (state !== null) fail('a second hello');
      if (msg.protocol !== PROTOCOL) fail(`the harness speaks ${msg.protocol}; this bot speaks ${PROTOCOL}`);
      state = new RunnerState(msg);
    } else if (msg.type === 'batch') {
      if (state === null) fail('a batch before hello');
      state.applyBatch(msg);
      const orders = strategy.onBatch(state, msg);
      if (!Array.isArray(orders)) fail('strategy must return an array of orders');
      if (orders.length > state.hello.caps.max_orders_per_batch) {
        fail(`strategy returned ${orders.length} orders, over the per-batch cap ${state.hello.caps.max_orders_per_batch}`);
      }
      const wire: { side: 'buy' | 'sell'; client_id: string; mint: string; quote_lamports?: string; token_amount?: string; max_slippage_bps: number }[] = [];
      for (const o of orders) {
        const checked = checkOrder(o);
        const clientId = state.freshClientId();
        if (checked.side === 'buy') {
          wire.push({ side: 'buy', client_id: clientId, mint: checked.mint, quote_lamports: checked.amountText, max_slippage_bps: checked.max_slippage_bps });
        } else {
          wire.push({ side: 'sell', client_id: clientId, mint: checked.mint, token_amount: checked.amountText, max_slippage_bps: checked.max_slippage_bps });
        }
        state.noteSent(clientId, { side: checked.side, mint: checked.mint, amount: checked.amount });
      }
      process.stdout.write(`${JSON.stringify({ type: 'reply', seq: msg.seq, orders: wire })}\n`);
      batches++;
    } else if (msg.type === 'done') {
      if (state === null) fail('done before hello');
      console.error(`done after ${batches} batches; final cash ${msg.account.cash_lamports}`);
      return;
    } else {
      fail(`unknown harness message type ${String((msg as { type?: unknown }).type)}`);
    }
  }
  fail(state === null ? 'input ended before hello' : `input ended before done (after ${batches} batches)`);
}

await main();
