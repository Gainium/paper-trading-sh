import {
  Ticker,
  ExchangeEnum,
  spotMakerFee,
  usdmMakerFee,
  coinmMakerFee,
  asterUsdmMakerFee,
  asterUsdmTakerFee,
  asterSpotMakerFee,
  asterSpotTakerFee,
} from './types'

export const sleep = (milliseconds: number): Promise<void> => {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

type BinanceTicker = {
  eventType: string
  eventTime: number
  symbol: string
  priceChange: string
  priceChangePercent: string
  weightedAvg: string
  prevDayClose: string
  curDayClose: string
  closeTradeQuantity: string
  bestBid: string
  bestBidQnt: string
  bestAsk: string
  bestAskQnt: string
  open: string
  high: string
  low: string
  volume: string
  volumeQuote: string
  openTime: number
  closeTime: number
  firstTradeId: number
  lastTradeId: number
  totalTrades: number
}

export const convertBinanceTickers = (tickers: BinanceTicker[]): Ticker[] => {
  return tickers.map((ticker) => ({
    bestAsk: +ticker.bestAsk,
    bestBid: +ticker.bestBid,
    bestAskQnt: +ticker.bestAskQnt,
    bestBidQnt: +ticker.bestBidQnt,
    symbol: ticker.symbol,
    time: ticker.eventTime,
    price: +ticker.curDayClose,
  }))
}

export const isFutures = (exchange: ExchangeEnum) => {
  return [
    ExchangeEnum.binanceCoinm,
    ExchangeEnum.binanceUsdm,
    ExchangeEnum.bybitCoinm,
    ExchangeEnum.bybitUsdm,
    ExchangeEnum.okxLinear,
    ExchangeEnum.okxInverse,
    ExchangeEnum.kucoinLinear,
    ExchangeEnum.kucoinInverse,
    ExchangeEnum.bitgetCoinm,
    ExchangeEnum.bitgetUsdm,
    ExchangeEnum.hyperliquidLinear,
    ExchangeEnum.krakenUsdm,
    ExchangeEnum.krakenCoinm,
    ExchangeEnum.asterUsdm,
  ].includes(exchange)
}

export const isCoinm = (exchange: ExchangeEnum) => {
  return [
    ExchangeEnum.binanceCoinm,
    ExchangeEnum.bybitCoinm,
    ExchangeEnum.okxInverse,
    ExchangeEnum.kucoinInverse,
    ExchangeEnum.bitgetCoinm,
    ExchangeEnum.krakenCoinm,
  ].includes(exchange)
}

/**
 * The simulated maker / taker fee rates for an exchange: the market type's
 * default, unless the venue has its own (Aster).
 */
export const paperFees = (
  exchange: ExchangeEnum,
): { maker: number; taker: number } => {
  if (exchange === ExchangeEnum.asterUsdm) {
    return { maker: asterUsdmMakerFee, taker: asterUsdmTakerFee }
  }
  if (exchange === ExchangeEnum.aster) {
    return { maker: asterSpotMakerFee, taker: asterSpotTakerFee }
  }
  if (!isFutures(exchange)) {
    return { maker: spotMakerFee, taker: spotMakerFee }
  }
  return isCoinm(exchange)
    ? { maker: coinmMakerFee, taker: coinmMakerFee * 5 }
    : { maker: usdmMakerFee, taker: usdmMakerFee * 2 }
}
