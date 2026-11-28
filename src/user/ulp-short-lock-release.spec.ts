process.env.NODE_ENV = 'testing'

/**
 * Spec 008: a lock release that is short only by float residue must land, and
 * so must the credit of the fill it belongs to.
 *
 * Run: `npm test` (mocha). Drives the real `increaseUserBalance` /
 * `applyWalletDelta` off the prototype over an in-memory `paperWallets` that
 * honours the `$gte` guards and the collection validator's floor, the way Mongo
 * does.
 */
import { describe, it } from 'mocha'
import assert from 'assert'

/* eslint-disable @typescript-eslint/no-require-imports */
// See reduce-only-clamp.spec.ts: `@Prop()` cannot resolve imported enum types
// under TS_NODE_TRANSPILE_ONLY, and nothing here builds a mongoose model.
require('@nestjs/mongoose/dist/decorators/prop.decorator').Prop = () => () =>
  undefined
const { UserService } = require('./user.service')
const { walletBalanceMin } = require('../schema/wallet.schema')

const USER = 'u1'

function makeService(
  wallets: Record<string, { free: number; locked: number }>,
) {
  const meets = (have: number, cond: any) =>
    cond === undefined || (typeof cond === 'object' ? have >= cond.$gte : true)
  const svc: any = Object.create(UserService.prototype)
  svc.walletModel = {
    findOne: (f: any) => ({
      exec: async () =>
        wallets[f.asset] ? { asset: f.asset, ...wallets[f.asset] } : null,
    }),
    updateOne: (f: any, update: any) => ({
      exec: async () => {
        const w = wallets[f.asset]
        if (!w || !meets(w.free, f.free) || !meets(w.locked, f.locked)) {
          return { acknowledged: true, matchedCount: 0 }
        }
        const free = w.free + (update.$inc.free ?? 0)
        const locked = w.locked + (update.$inc.locked ?? 0)
        if (free < walletBalanceMin || locked < walletBalanceMin) {
          throw new Error('Document failed validation')
        }
        w.free = free
        w.locked = locked
        return { acknowledged: true, matchedCount: 1 }
      },
    }),
  }
  return svc
}

describe('spec 008: lock release short by float residue', () => {
  // §2.1: the prod line, verbatim numbers.
  const release = 1735663939.79666
  const held = 1735663939.7966597

  it('§1.1 lands the release and the fill credit when locked is one ulp short', async () => {
    const wallets = {
      REKT: { free: 613881518.1237905, locked: held },
      USD: { free: 10, locked: 0 },
    }
    const svc = makeService(wallets)
    const res = await svc.increaseUserBalance(
      USER,
      { free: 140.27479751682026, locked: 0, asset: 'USD' },
      { free: 0, asset: 'REKT', locked: -release },
    )
    assert.strictEqual(res, 'applied')
    assert.strictEqual(wallets.REKT.locked, 0) // §1.3: exactly the floor of what it held
    assert.strictEqual(wallets.REKT.free, 613881518.1237905)
    assert.ok(Math.abs(wallets.USD.free - 150.27479751682026) < 1e-9)
  })

  it('§1.2 still refuses a release that is short by real drift', async () => {
    const wallets = {
      REKT: { free: 0, locked: release - 1 },
      USD: { free: 10, locked: 0 },
    }
    const svc = makeService(wallets)
    const res = await svc.increaseUserBalance(
      USER,
      { free: 140, locked: 0, asset: 'USD' },
      { free: 0, asset: 'REKT', locked: -release },
    )
    assert.strictEqual(res, 'failed')
    assert.strictEqual(wallets.REKT.locked, release - 1)
    assert.strictEqual(wallets.USD.free, 10)
  })

  it('§1.2 a small-unit release short by the same absolute 3e-7 is still drift', async () => {
    // 3e-7 is residue at 1.7e9 but a real shortfall on a 5-unit lock.
    const wallets = {
      USDT: { free: 0, locked: 5 - 3e-7 },
      BTC: { free: 0, locked: 0 },
    }
    const svc = makeService(wallets)
    const res = await svc.increaseUserBalance(
      USER,
      { free: 0.0001, locked: 0, asset: 'BTC' },
      { free: 0, asset: 'USDT', locked: -5 },
    )
    assert.strictEqual(res, 'failed')
    assert.strictEqual(wallets.BTC.free, 0)
  })
})
