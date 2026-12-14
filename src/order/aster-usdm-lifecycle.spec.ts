process.env.NODE_ENV = 'testing'

/**
 * Paper Aster USDⓈ-M (`asterUsdm`): an order's whole life on the simulator.
 *
 * main-app maps `paperAsterUsdm` to `asterUsdm` before it calls paper-trading,
 * so the simulator sees the real id. Aster perps are Binance-USDⓈ-M shaped:
 * linear futures settled in the quote coin, prices on the Redis channel
 * `trade@{symbol}@asterUsdm` that websocket-connector publishes. Fees are
 * Aster's default tier: maker 0, taker 0.04 %.
 *
 * Run: `npm test` (mocha). The harness drives the real OrderService off the
 * prototype (decorators and mutexes included) with in-memory models and
 * wallet, no Nest container, no Mongo, no Redis.
 */
import { describe, it } from 'mocha'
import assert from 'assert'
import {
  ExchangeEnum,
  ExchangeInfo,
  asterUsdmMakerFee,
  asterUsdmTakerFee,
} from '../exchange/types'
import { isCoinm, isFutures, paperFees } from '../exchange/utils'
import { paperOrderFee } from './fees'

/* eslint-disable @typescript-eslint/no-require-imports */
// See reduce-only-clamp.spec.ts: `@Prop()` cannot resolve imported enum types
// under TS_NODE_TRANSPILE_ONLY, and nothing here builds a mongoose model.
require('@nestjs/mongoose/dist/decorators/prop.decorator').Prop = () => () =>
  undefined
const { OrderService } = require('./order.service')
const { PositionSide, PositionStatus } = require('../schema/positions.schema')

const EX = ExchangeEnum.asterUsdm
const SYMBOL = 'BTCUSDT'
const LEVERAGE = 5

const symbolInfo: ExchangeInfo = {
  baseAsset: {
    minAmount: 0.001,
    maxAmount: 1e6,
    step: 0.001,
    name: 'BTC',
    maxMarketAmount: 1e6,
  },
  quoteAsset: { minAmount: 5, name: 'USDT' },
  maxOrders: 200,
  priceAssetPrecision: 1,
}

const later = <T>(v: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(v), 2))

let idSeq = 0
const oid = () => {
  const id = `id-${++idSeq}`
  return { toString: () => id }
}

function makeUser(id: string): any {
  const u: any = { toString: () => id, id }
  u._id = u
  return u
}

function makeService(opts: { hedge?: boolean; price: number }) {
  const user = makeUser('user-aster')
  const wallet = new Map<string, { free: number; locked: number }>([
    ['USDT', { free: 10_000, locked: 0 }],
  ])
  const orders: any[] = []
  const positions: any[] = []
  const subscribed: string[] = []
  const svc: any = Object.create(OrderService.prototype)
  svc.watchSymbols = new Map()
  svc.tickerTimeMap = new Map()
  svc.symbolPriceMap = new Map()
  svc.tickerSignatureMap = new Map()
  svc.currentOrders = new Map()
  svc.currentPositions = new Map()
  svc.symbolsMap = new Map()
  svc.codePairMap = new Map()
  svc.liquidatingPositions = new Set()
  svc.newDataLimit = 30_000
  svc.redisCb = svc.redisCb.bind(svc)
  svc.processTickers = svc.processTickers.bind(svc)
  svc.redisClient = {
    subscribe: (k: string) => subscribed.push(k),
    unsubscribe: () => undefined,
  }
  svc.userGateway = {
    sendOrderToClient: () => undefined,
    sendBalanceToClient: () => undefined,
  }
  const balanceView = () => ({
    balance: [...wallet.entries()].map(([asset, w]) => ({ asset, ...w })),
  })
  svc.userService = {
    getUserByKeyAndSecretOrThrow: async () => user,
    getUserByIdOrThrow: async () => user,
    getUserBalanceByUserIdOrThrow: async () => balanceView(),
    increaseUserBalance: async (
      _u: unknown,
      ...d: { asset: string; free: number; locked: number }[]
    ) => {
      for (const x of d) {
        const w = wallet.get(x.asset) ?? { free: 0, locked: 0 }
        w.free += x.free
        w.locked += x.locked
        wallet.set(x.asset, w)
      }
      return 'applied'
    },
  }
  const asked: { exchange: string; symbol: string }[] = []
  svc.exchangeService = {
    getExchangeInfo: async (symbol: string, exchange: string) => {
      asked.push({ exchange, symbol })
      return symbolInfo
    },
    getLatestPriceInExchange: async () => ({ status: 'OK', data: opts.price }),
  }
  svc.hedgeModel = {
    findOne: () => later(opts.hedge ? { hedge: true } : null),
  }
  svc.leverageModel = {
    findOne: () => later({ leverage: LEVERAGE }),
    create: () => later(null),
    updateOne: () => later(null),
  }
  svc.orderModel = {
    create: async (doc: any) => {
      const _id = oid()
      const row = {
        ...doc,
        _id,
        id: _id.toString(),
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      orders.push(row)
      return later(row)
    },
    updateOne: (filter: any, update: any) => ({
      exec: () => {
        const row = orders.find((o) => o._id === filter._id)
        const guard = filter?.filledAmount?.$lte
        const matched =
          !!row && (guard === undefined || row.filledAmount <= guard)
        if (matched) {
          for (const [k, v] of Object.entries(update.$inc ?? {})) {
            row[k] += v as number
          }
          for (const k of ['avgFilledPrice', 'status', 'updatedAt']) {
            if (k in update) row[k] = update[k]
          }
        }
        return later({
          acknowledged: true,
          matchedCount: matched ? 1 : 0,
          modifiedCount: matched ? 1 : 0,
        })
      },
    }),
    findOneAndUpdate: () => later(null),
  }
  svc.positionModel = {
    create: async (doc: any) => {
      const _id = oid()
      const row = { ...doc, _id, id: _id.toString() }
      positions.push(row)
      return later(row)
    },
    findOneAndUpdate: async (filter: any, doc: any) => {
      const i = positions.findIndex((p) => p.uuid === filter.uuid)
      if (i >= 0) positions[i] = { ...positions[i], ...doc }
      return later(positions[i] ?? null)
    },
  }
  return { svc, user, wallet, orders, positions, subscribed, asked }
}

/** The message websocket-connector's CommonConnector.cbWs publishes. */
const asterTick = (price: number) =>
  JSON.stringify({
    symbol: SYMBOL,
    time: Date.now(),
    price,
    volume: 1,
    bestAsk: price,
    bestBid: price,
    bestAskQnt: 0,
    bestBidQnt: 0,
    uniqueMessageId: `${SYMBOL}@${price}@${EX}`,
    eventTime: Date.now(),
    exchange: EX,
  })

const until = async (cond: () => boolean, what: string) => {
  for (let i = 0; i < 200; i++) {
    if (cond()) return
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.fail(`timed out waiting for ${what}`)
}

const close = (a: number, b: number, what: string) =>
  assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} != ${b}`)

const dto = (over: Record<string, unknown>) => ({
  key: 'k',
  secret: 's',
  symbol: SYMBOL,
  exchange: EX,
  positionSide: PositionSide.both,
  reduceOnly: false,
  ...over,
})

describe('paper asterUsdm order lifecycle', () => {
  it('asterUsdm is linear futures with Aster’s default fees', () => {
    assert.strictEqual(isFutures(EX), true)
    assert.strictEqual(isCoinm(EX), false)
    assert.deepStrictEqual(paperFees(EX), { maker: 0, taker: 0.0004 })
    assert.strictEqual(asterUsdmMakerFee, 0)
    assert.strictEqual(asterUsdmTakerFee, 0.0004)
  })

  it('other venues keep their fees', () => {
    assert.deepStrictEqual(paperFees(ExchangeEnum.binanceUsdm), {
      maker: 0.0002,
      taker: 0.0004,
    })
    assert.deepStrictEqual(paperFees(ExchangeEnum.hyperliquidLinear), {
      maker: 0.0002,
      taker: 0.0004,
    })
    assert.deepStrictEqual(paperFees(ExchangeEnum.binanceCoinm), {
      maker: 0.0001,
      taker: 0.0005,
    })
    assert.deepStrictEqual(paperFees(ExchangeEnum.binance), {
      maker: 0.001,
      taker: 0.001,
    })
  })

  it('places a limit, fills it when an Aster tick crosses, then fills a market order into the same position', async () => {
    const { svc, wallet, orders, positions, subscribed, asked } = makeService({
      price: 100_000,
    })

    // 1. a buy limit below the market rests
    const placed = await svc.createOrder(
      dto({
        side: 'BUY',
        type: 'LIMIT',
        price: 99_000,
        amount: 0.01,
        externalId: 'L-1',
      }),
    )
    assert.strictEqual(placed.status, 'NEW')
    assert.ok(asked.every((a) => a.exchange === EX))
    assert.deepStrictEqual(subscribed, [`trade@${SYMBOL}@${EX}`])
    assert.strictEqual(orders[0].feePerc, 0)
    // a resting futures limit reserves nothing yet
    assert.deepStrictEqual(wallet.get('USDT'), { free: 10_000, locked: 0 })

    // 2. a tick above the limit does not fill it
    svc.redisCb(asterTick(99_500))
    await new Promise((r) => setTimeout(r, 30))
    assert.strictEqual(orders[0].status, 'NEW')
    assert.strictEqual(positions.length, 0)

    // 3. a tick through the limit fills it at the limit price, maker fee 0
    svc.redisCb(asterTick(98_900))
    await until(() => positions.length === 1, 'the position')
    await until(() => wallet.get('USDT')!.locked > 0, 'the margin')
    assert.strictEqual(orders[0].status, 'FILLED')
    close(orders[0].filledAmount, 0.01, 'filled')
    close(orders[0].avgFilledPrice, 99_000, 'fill price')
    assert.strictEqual(orders[0].fee, 0)
    assert.deepStrictEqual(paperOrderFee(orders[0]), {})
    const p = positions[0]
    assert.strictEqual(p.exchange, EX)
    assert.strictEqual(p.positionSide, PositionSide.long)
    assert.strictEqual(p.status, PositionStatus.new)
    close(p.positionAmt, 0.01, 'position size')
    close(p.entryPrice, 99_000, 'entry')
    close(p.margin, (0.01 * 99_000) / LEVERAGE, 'margin')
    close(wallet.get('USDT')!.locked, 198, 'locked margin')
    close(wallet.get('USDT')!.free, 10_000 - 198, 'free')

    // 4. a market buy fills at the last Aster price, taker fee 0.04 %
    const m = await svc.createOrder(
      dto({
        side: 'BUY',
        type: 'MARKET',
        price: 0,
        amount: 0.01,
        externalId: 'M-1',
      }),
    )
    assert.strictEqual(m.status, 'FILLED')
    const mo = orders[1]
    close(mo.avgFilledPrice, 98_900, 'market price')
    const fee = 0.01 * 98_900 * 0.0004
    close(mo.fee, fee, 'taker fee')
    assert.deepStrictEqual(paperOrderFee(mo), {
      feePaid: `${mo.fee}`,
      feeSide: 'quote',
    })
    assert.strictEqual(positions.length, 1, 'one position, not two')
    const after = svc.getPositionsBySymbols([SYMBOL])[0]
    close(after.positionAmt, 0.02, 'position size')
    close(after.entryPrice, (99_000 + 98_900) / 2, 'average entry')
    const margin2 = (0.01 * 98_900) / LEVERAGE
    close(wallet.get('USDT')!.locked, 198 + margin2, 'locked margin')
    close(wallet.get('USDT')!.free, 10_000 - 198 - margin2 - fee, 'free')
  })

  it('a sell limit above the market fills on an up tick and opens a short in one-way mode', async () => {
    const { svc, orders, positions } = makeService({ price: 100_000 })
    await svc.createOrder(
      dto({
        side: 'SELL',
        type: 'LIMIT',
        price: 101_000,
        amount: 0.002,
        externalId: 'S-1',
      }),
    )
    svc.redisCb(asterTick(101_100))
    await until(() => positions.length === 1, 'the short')
    assert.strictEqual(orders[0].status, 'FILLED')
    assert.strictEqual(positions[0].positionSide, PositionSide.short)
    close(positions[0].positionAmt, 0.002, 'short size')
  })

  it('hedge mode refuses an order without a position side, and opens a LONG leg with one', async () => {
    const { svc, positions } = makeService({ hedge: true, price: 100_000 })
    await assert.rejects(
      svc.createOrder(
        dto({
          side: 'BUY',
          type: 'MARKET',
          price: 0,
          amount: 0.01,
          externalId: 'H-0',
        }),
      ),
      /Position side must be specified in hedge mode/,
    )
    await svc.createOrder(
      dto({
        side: 'BUY',
        type: 'MARKET',
        price: 0,
        amount: 0.01,
        externalId: 'H-1',
        positionSide: PositionSide.long,
      }),
    )
    assert.strictEqual(positions.length, 1)
    assert.strictEqual(positions[0].positionSide, PositionSide.long)
  })
})
