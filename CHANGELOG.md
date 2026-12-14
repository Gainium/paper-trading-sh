# Changelog  
All notable changes to this project will be documented in this file.  
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.5.0] - 2026-12-14

### Added

- Aster spot (`aster`) as a simulated venue: spot wallet fills, prices from the venue's trade stream, maker 0.005 % / taker 0.04 % fees
- Aster USDⓈ-M perpetuals (`asterUsdm`) as a simulated venue: linear futures, prices from the venue's trade stream, maker 0 % / taker 0.04 % fees

## [1.4.6] - 2026-12-14

### Security

- Update mongoose to 9.x (MongoDB driver 7.9) and force patched engine.io, ws and cross-spawn releases

## [1.4.5] - 2026-12-09

### Fixed

- Paper futures: a leverage change is no longer refused by a leverage lock left behind after the position closed; the lock is now checked against the open positions on the symbol before refusing.

## [1.4.4] - 2026-12-07

### Security

- Bump mongoose to 8.24.10

## [1.4.3] - 2026-11-28

### Fixed

- Paper wallets no longer drop the proceeds of a final partial fill when the released lock differs from the held amount only by floating-point rounding

## [1.4.2] - 2026-11-24

### Fixed

- Paper limit orders no longer fill past their own size when several price ticks queue behind a fill that is still being written; the fill is sized from the order's current state and the order write is guarded so a refused fill never moves the wallet.

## [1.4.1] - 2026-11-23

### Security

- Upgraded mongoose to 8.24.7 for upstream query-sanitization and prototype-property hardening fixes

## [1.4.0] - 2026-11-15

### Added

- Best bid and best ask (bookTicker), forwarded from the real exchange

## [1.3.12] - 2026-10-22
### Fixed
- Two paper futures fills for the same user and symbol arriving on the same price tick no longer open two separate positions. The position lookup and the create for a new position were separated by database round trips and serialised only per order, so both fills could miss the position and each create one; the second copy was never reduced or closed. Position updates are now serialised per user and symbol, so the fills merge into one position as on the exchange. Spec 005.

## [1.3.11] - 2026-09-08
### Added
- `PAPER_FEE_ASSET_SYMBOLS` (comma-separated) reports the listed symbols' fee as paid in a third asset (`PAPER_FEE_ASSET`, default `GNM`) instead of split onto `feeSide: base | quote` — for testing the platform's BNB/BGB/KCS-style discount-asset path without a real account that has one. The charged amount and wallet debit are unchanged; only the reported asset changes. Spec 004. Supersedes an earlier, unshipped `PAPER_ZERO_FEE_SYMBOLS` attempt at the same underlying need — a confirmed-zero fee has nowhere to land in the observed-fee contract (`hasObservedFee`/`observedFeeSplit` both gate on `amount > 0`, by design) and TP-quantity sizing never reads a fee amount for anything besides the third-asset check, so forcing 0% never could have changed TP sizing. The third-asset path is real, observed, and already the exact gate (`ordersFeeIsThirdAssetOnly`, spec 014/015) that skips the TP gross-up.

## [1.3.10] - 2026-09-08
### Fixed
- `UserGateway.sendOrderToClient`'s socket.io `order` push now carries `feePaid`/`feeSide`, the same fields `paperOrderFee` has reported on the REST endpoints since 1.3.8. That push feeds main-app's live order-update stream — the path TP placement actually runs on — and every one of its 5 call sites had been passing the raw order (`fee`/`feePerc` only) instead. Fixed at the one place all five funnel through, so a filled paper order's fee now reaches main-app on both paths a real exchange's fee does. Spec 003; companion fixes in `websocket-connector-sh` (spec 004) and `main-app-sh` (spec 017) are required for the fee to actually reach main-app.

## [1.3.9] - 2026-09-03
### Added
- CI now runs a real `npm test` (mocha) on every PR. `fees.spec.ts` was
  previously a standalone ts-node script with no test runner — converted
  to real mocha `describe`/`it`.

## [1.3.8] - 2026-08-27
### Added
- **The simulated fee is now reported on the order**, as `feePaid` + `feeSide` on `CommonOrder`, keeping this service in lockstep with exchange-connector core 1.20.8, where every venue now records the fee it actually charged. The simulator has always CHARGED a fee — `order.fee`, accrued across partial fills and debited from the paper wallet — and never reported one, so a paper deal's cost reached main-app only as a `qty * price * rate` estimate. Reporting the number the simulation actually took lets the consumer treat the paper and live paths identically. `feeAsset` and `feeBreakdown` are declared for contract parity but unused here: the simulator always charges in one side of the pair.
- `feeSide` restates, in one place, the rule the simulator already applies when it debits the wallet — inverse futures settle in the base coin, linear futures in the quote coin, and spot takes the fee out of the asset RECEIVED (base on a buy, quote on a sell). Covered by a standalone ts-node check (`src/order/fees.spec.ts`; this repo has no test runner), written against the debit each code path performs so the two cannot drift apart silently.
- A zero fee is reported as NO fee rather than `feePaid: '0'`, matching the live connectors: an absent fee means "keep your estimate", and a `0` would teach a consumer that the fill was free.

## [1.3.7] - 2026-08-24
### Security
- `GET /user/verify` is rate limited. It answers "are these credentials valid?" as a clean boolean, with plaintext secrets behind it and no lockout anywhere, so guessing was unbounded (GHSA-5xf3-v5jf-jwrc). Default 30 requests per minute per source, which sits far above the legitimate caller — main-app verifying a paper connection — and far below a brute-force rate. Tune with `VERIFY_RATE_LIMIT` and `VERIFY_RATE_WINDOW_MS`. The limiter is deliberately dependency-free and bounds its own key table, so it cannot itself be turned into a memory-exhaustion vector.

## [1.3.6] - 2026-08-21
### Security
- The listen interface is configurable via `APP_HOST`. The default is unchanged — all interfaces, the exact `listen(port)` call this service has always made — because under Docker this runs as its own container and the api/connector containers reach it over the compose network. A deployment where every client shares one host can now set `APP_HOST=127.0.0.1` and take the service off the network entirely, which is worth doing wherever that network exposure is not needed.

## [1.3.5] - 2026-08-21
### Security
- A wallet top-up with a non-finite amount is rejected instead of corrupting the balance. The guard was a bare `amount < 0`, and `NaN < 0` is false, so `NaN` slipped past it and `$inc` wrote the wallet's free balance to `NaN`. Reported as GHSA-5xf3-v5jf-jwrc.
- Order lookups no longer return another tenant's order out of the in-memory cache. `GET /order` and `GET /order/{id}` authenticated the caller and then read a process-global cache keyed only by `(symbol, externalId)` or by order id — with no ownership check — returning that hit before the user-scoped database query ever ran. A cached order now goes only to its owner; anything else falls through to the query, which was already correctly scoped. Reported as GHSA-5xf3-v5jf-jwrc.

## [1.3.4] - 2026-08-18
### Security
- Authentication now rejects non-string API credentials before they reach the database. `key` and `secret` are declared `string`, but that type is erased at runtime and the service installs no global `ValidationPipe`, so an object supplied in a query string or JSON body was forwarded into the Mongoose filter as MongoDB query operators — turning the exact-match credential lookup in `getUserByKeyAndSecretOrThrow` into a predicate that matched an arbitrary account. Since every authenticated entry point (user, order, and the WebSocket gateway) converges on that one method, this bypassed authentication for all of them. Reported as GHSA-8p69-9fjc-6g78.

## [1.3.3] - 2026-08-05
### Fixed
- Paper futures: a liquidation now closes the position that was actually liquidated. The close re-derived its target from `(user, positionSide)`, so when a user held several same-side positions on one symbol every liquidation resolved to whichever came first — one closed, the rest stayed `NEW` with an untouched `positionAmt` and were re-liquidated on every following tick without end.

## [1.3.2] - 2026-06-29
### Fixed
- `updateBalances` no longer spams `TypeError ... reading 'quoteAsset'` for orders/positions on delisted or expired symbols: `getExchangeInfo` now throws instead of returning an undefined `data` when a symbol can't be resolved, and the reconciliation loops skip unresolvable instruments quietly.
### Added
- Daily orphan sweep (`sweepOrphanPositions`): closes stale `NEW` futures positions (idle >180d) whose symbol no longer resolves — dead instruments that could never close on their own and had accumulated since 2023.

## [1.3.1] - 2026-06-29
### Fixed
- User gateway: clear stale client ids from subscriber maps on disconnect (no more leaking dead sockets / unbounded map growth)

## [1.3.0] - 2026-06-22
### Added
- Get funding rate hsitory

## [1.2.3] – 2026-05-07
### Fixed
- Crash on start

## [1.2.2] – 2026-04-14
### Changed
- Connection string

## [1.2.1] – 2026-03-24
### Changed
- Remove hyperliquid name mapping

## [1.2.0] – 2026-03-04
### Added
- Kraken

## [1.1.6] – 2025-12-16
### Fixed
- Hyperliquid ticker processing issue. 

## [1.1.5] – 2025-10-19
### Fixed
- Type error. 

## [1.1.4] – 2025-10-14
### Fixed
- Subscribe to tickers. Channel name. 

## [1.1.3] – 2025-10-09
### Fixed
- Liquidation error

## [1.1.2] – 2025-10-03
### Fixed
- x1 leverage short position liquidation price

## [1.1.1] – 2025-10-01
### Fixed
- Subscribe symbol at limit order

## [1.1.0] – 2025-09-24
### Added
- Hyperliquid integration

## [1.0.7] - 2025-08-28
### Fixed
- Type error in addSymbols method

## [1.0.6] - 2025-07-21
### Fixed
- Wrong position leverage when open position by limit order

## [1.0.5] - 2025-07-02
### Changed
- Updated all npm dependencies to latest versions

## [1.0.4] - 2025-06-30
### Changed
- Switched to npm package manager
- Removed yarn.lock file (no longer needed with npm)

## [1.0.3] - 2025-06-27
### Added

### Changed
- Bumped dependencies versions to fix known vulnerabilities

### Fixed
- Fixed type errors
- Removed unused binance-node-api dependency

## [1.0.1] - 2025-01-26  
### Added  
- Initial public release of the **Paper Trading Exchange Simulator**.  
- Spot and futures (USDM & COIN-M) paper trading engine with limit/market orders, reduce-only support, leverage and hedge-mode.  
- Multi-exchange support: Binance, Bybit, KuCoin, OKX, Bitget (spot & futures).  
- Real-time order matching via WebSocket/Redis ticker feeds.  
- REST API for latest price, exchange info, candles, trades, order management and positions.  

### Changed  


### Fixed
