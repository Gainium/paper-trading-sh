process.env.NODE_ENV = 'testing'

/**
 * Paper Aster spot (`aster`): an order's life on the simulator.
 *
 * main-app maps `paperAster` to `aster` before it calls paper-trading, so the
 * simulator sees the real id. Aster spot is Binance-spot shaped: no leverage,
 * no positions, the wallet moves on every fill, prices on the Redis channel
 * `trade@{symbol}@aster`. Fees are Aster's published spot base tier:
 * maker 0.005 %, taker 0.04 %.
 *
 * Run: `npm test` (mocha). Same in-memory harness as
 * aster-usdm-lifecycle.spec.ts.
 */
import { describe, it } from 'mocha'
import assert from 'assert'
import {
  ExchangeEnum,
  ExchangeInfo,
  asterSpotMakerFee,
  asterSpotTakerFee,
} from '../exchange/types'
import { isCoinm, isFutures, paperFees } from '../exchange/utils'
import { paperOrderFee } from './fees'

/* eslint-disable @typescript-eslint/no-require-imports */
// See reduce-only-clamp.spec.ts: `@Prop()` cannot resolve imported enum types
// under TS_NODE_TRANSPILE_ONLY, and nothing here builds a mongoose model.
require('@nestjs/mongoose/dist/decorators/prop.decorator').Prop = () => () =>
  undefined
const { OrderService } = require('./order.service')
const { PositionSide } = require('../schema/positions.schema')

const EX = ExchangeEnum.aster
const SYMBOL = 'ASTERUSDT'
const LEVERAGE = 1

const symbolInfo: ExchangeInfo = {
  baseAsset: {
    minAmount: 0.01,
    maxAmount: 1e7,
    step: 0.01,
    name: 'ASTER',
    maxMarketAmount: 1e7,
  },
  quoteAsset: { minAmount: 5, name: 'USDT' },
  maxOrders: 200,
  priceAssetPrecision: 4,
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
  const user = makeUser('user-aster-spot')
  const wallet = new Map<string, { free: number; locked: number }>([
    ['USDT', { free: 10_000, locked: 0 }],
    ['ASTER', { free: 0, locked: 0 }],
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
const asterTick = (price: number, qty = 1_000) =>
  JSON.stringify({
    symbol: SYMBOL,
    time: Date.now(),
    price,
    volume: 1,
    bestAsk: price,
    bestBid: price,
    bestAskQnt: qty,
    bestBidQnt: qty,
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

describe('paper aster spot order lifecycle', () => {
  it('aster is spot with Aster’s published spot fees', () => {
    assert.strictEqual(EX, 'aster')
    assert.strictEqual(isFutures(EX), false)
    assert.strictEqual(isCoinm(EX), false)
    assert.deepStrictEqual(paperFees(EX), { maker: 0.00005, taker: 0.0004 })
    assert.strictEqual(asterSpotMakerFee, 0.00005)
    assert.strictEqual(asterSpotTakerFee, 0.0004)
  })

  it('other venues keep their fees', () => {
    for (const ex of [
      ExchangeEnum.binance,
      ExchangeEnum.bybit,
      ExchangeEnum.kucoin,
      ExchangeEnum.okx,
      ExchangeEnum.bitget,
      ExchangeEnum.hyperliquid,
      ExchangeEnum.kraken,
    ]) {
      assert.deepStrictEqual(paperFees(ex), { maker: 0.001, taker: 0.001 }, ex)
    }
    assert.deepStrictEqual(paperFees(ExchangeEnum.asterUsdm), {
      maker: 0,
      taker: 0.0004,
    })
    assert.deepStrictEqual(paperFees(ExchangeEnum.binanceUsdm), {
      maker: 0.0002,
      taker: 0.0004,
    })
    assert.deepStrictEqual(paperFees(ExchangeEnum.binanceCoinm), {
      maker: 0.0001,
      taker: 0.0005,
    })
  })

  it('a market buy pays the taker fee in the base coin, then a resting sell limit fills on an Aster tick at the maker fee', async () => {
    const { svc, wallet, orders, positions, subscribed, asked } = makeService({
      price: 1.5,
    })

    // 1. market buy 100 ASTER at 1.5, taker 0.04 % out of the coin received
    const m = await svc.createOrder(
      dto({
        side: 'BUY',
        type: 'MARKET',
        price: 0,
        amount: 100,
        externalId: 'M-1',
      }),
    )
    assert.strictEqual(m.status, 'FILLED')
    assert.ok(asked.length > 0 && asked.every((a) => a.exchange === EX))
    const mo = orders[0]
    close(mo.feePerc, 0.0004, 'taker rate')
    close(mo.fee, 100 * 0.0004, 'taker fee')
    assert.deepStrictEqual(paperOrderFee(mo), {
      feePaid: `${mo.fee}`,
      feeSide: 'base',
    })
    close(wallet.get('USDT')!.free, 10_000 - 150, 'USDT after buy')
    close(wallet.get('ASTER')!.free, 100 - 0.04, 'ASTER after buy')
    assert.strictEqual(positions.length, 0, 'spot opens no position')

    // 2. a sell limit above the market rests and locks the coin
    const placed = await svc.createOrder(
      dto({
        side: 'SELL',
        type: 'LIMIT',
        price: 1.6,
        amount: 50,
        externalId: 'L-1',
      }),
    )
    assert.strictEqual(placed.status, 'NEW')
    assert.ok(subscribed.includes(`trade@${SYMBOL}@${EX}`))
    close(wallet.get('ASTER')!.locked, 50, 'ASTER locked')

    // 3. a tick below the limit does not fill it
    svc.redisCb(asterTick(1.55))
    await new Promise((r) => setTimeout(r, 30))
    assert.strictEqual(orders[1].status, 'NEW')

    // 4. a tick through it fills at the limit price, maker 0.005 % in quote
    svc.redisCb(asterTick(1.61))
    await until(() => orders[1].status === 'FILLED', 'the sell fill')
    await until(() => wallet.get('ASTER')!.locked === 0, 'the release')
    const lo = orders[1]
    close(lo.avgFilledPrice, 1.6, 'fill price')
    const fee = 50 * 1.6 * 0.00005
    close(lo.fee, fee, 'maker fee')
    assert.deepStrictEqual(paperOrderFee(lo), {
      feePaid: `${lo.fee}`,
      feeSide: 'quote',
    })
    close(wallet.get('USDT')!.free, 10_000 - 150 + 80 - fee, 'USDT after sell')
    close(wallet.get('ASTER')!.free, 100 - 0.04 - 50, 'ASTER after sell')
    assert.strictEqual(positions.length, 0, 'still no position')
  })
})
