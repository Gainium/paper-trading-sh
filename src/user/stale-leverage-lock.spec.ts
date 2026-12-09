process.env.NODE_ENV = 'testing'

/**
 * Spec 009: a leverage lock left behind by a closed position must not refuse a
 * leverage change.
 *
 * Run: `npm test` (mocha). Drives the real `changeLeverage` off the prototype
 * over in-memory leverage / position / hedge models.
 */
import { describe, it } from 'mocha'
import assert from 'assert'

/* eslint-disable @typescript-eslint/no-require-imports */
// See reduce-only-clamp.spec.ts: `@Prop()` cannot resolve imported enum types
// under TS_NODE_TRANSPILE_ONLY, and nothing here builds a mongoose model.
require('@nestjs/mongoose/dist/decorators/prop.decorator').Prop = () => () =>
  undefined
const { UserService } = require('./user.service')

const USER = 'u1'

const matches = (doc: any, filter: any) =>
  Object.entries(filter).every(([k, v]) => String(doc[k]) === String(v))

function makeService(opts: {
  leverage: { side: string; leverage: number; locked: boolean }
  positions: { positionSide: string; status: string }[]
  hedge?: boolean
}) {
  const row: any = {
    _id: 'lev1',
    user: USER,
    symbol: 'ETHUSDT',
    ...opts.leverage,
  }
  const positions = opts.positions.map((p) => ({
    user: USER,
    symbol: 'ETHUSDT',
    ...p,
  }))
  const svc: any = Object.create(UserService.prototype)
  svc.getUserByKeyAndSecretOrThrow = async () => ({ _id: USER })
  svc.leverageModel = {
    findOne: async (f: any) => (matches(row, f) ? row : null),
    create: async () => {
      throw new Error('unexpected create')
    },
    updateOne: async (_f: any, u: any) => Object.assign(row, u.$set),
  }
  svc.positionModel = {
    exists: async (f: any) =>
      positions.find((p) => matches(p, f)) ? { _id: 'p' } : null,
  }
  svc.hedgeModel = {
    findOne: async () => ({ hedge: !!opts.hedge }),
  }
  return { svc, row }
}

const call = (svc: any, leverage: number, side: string) =>
  svc.changeLeverage('k', 's', 'ETHUSDT', leverage, side)

describe('spec 009: stale leverage lock', () => {
  it('§1.2 one-way: locked BOTH row, no open position -> applies and unlocks', async () => {
    const { svc, row } = makeService({
      leverage: { side: 'BOTH', leverage: 1, locked: true },
      positions: [{ positionSide: 'LONG', status: 'CLOSED' }],
    })
    assert.strictEqual(await call(svc, 2, 'BOTH'), 2)
    assert.strictEqual(row.leverage, 2)
    assert.strictEqual(row.locked, false)
  })

  it('§1.3 one-way: open position on the symbol -> still refused, row untouched', async () => {
    const { svc, row } = makeService({
      leverage: { side: 'BOTH', leverage: 1, locked: true },
      positions: [{ positionSide: 'LONG', status: 'NEW' }],
    })
    await assert.rejects(call(svc, 2, 'BOTH'), /active position/)
    assert.strictEqual(row.leverage, 1)
    assert.strictEqual(row.locked, true)
  })

  it('§1.3 hedge: open position on the requested side -> still refused', async () => {
    const { svc } = makeService({
      hedge: true,
      leverage: { side: 'SHORT', leverage: 1, locked: true },
      positions: [{ positionSide: 'SHORT', status: 'NEW' }],
    })
    await assert.rejects(call(svc, 3, 'SHORT'), /active position/)
  })

  it('§1.2 hedge: only the other side is open -> applies', async () => {
    const { svc, row } = makeService({
      hedge: true,
      leverage: { side: 'SHORT', leverage: 1, locked: true },
      positions: [{ positionSide: 'LONG', status: 'NEW' }],
    })
    assert.strictEqual(await call(svc, 3, 'SHORT'), 3)
    assert.strictEqual(row.locked, false)
  })

  it('unchanged: same leverage while locked -> returns it, no write', async () => {
    const { svc, row } = makeService({
      leverage: { side: 'BOTH', leverage: 2, locked: true },
      positions: [{ positionSide: 'LONG', status: 'NEW' }],
    })
    assert.strictEqual(await call(svc, 2, 'BOTH'), 2)
    assert.strictEqual(row.locked, true)
  })
})
