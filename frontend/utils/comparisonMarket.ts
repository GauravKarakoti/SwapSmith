// Bitpont uses a network prefix for EVM markets and no prefix for Solana.
// Do not guess for wrapped assets, USDC.e, or provider-specific network aliases.
const networks = new Map([
  ['solana', { name: 'Solana', native: 'SOL' }],
  ['base', { name: 'Base', native: 'ETH' }],
  ['ethereum', { name: 'Ethereum', native: 'ETH' }],
  ['arbitrum', { name: 'Arbitrum', native: 'ETH' }],
  ['avalanche', { name: 'Avalanche', native: 'AVAX' }],
  ['polygon', { name: 'Polygon', native: 'POL' }],
])

export type MarketInput = {
  depositNetwork: string
  settleNetwork: string
  depositCoin: string
  settleCoin: string
}

export function comparisonMarket(quote: MarketInput) {
  if (![quote.depositNetwork, quote.settleNetwork, quote.depositCoin, quote.settleCoin]
    .every(value => typeof value === 'string')) return null
  const from = quote.depositNetwork.toLowerCase()
  const to = quote.settleNetwork.toLowerCase()
  const source = networks.get(from)
  const destination = networks.get(to)
  if (!source || !destination) return null

  const sell = quote.depositCoin.toUpperCase()
  const buy = quote.settleCoin.toUpperCase()
  if (from !== to && sell === 'USDC' && buy === 'USDC') {
    return {
      preview: true,
      label: `USDC from ${source.name} to ${destination.name}`,
      path: `/bridge/${from}/usdc/${to}/usdc/#bridgeTicket`,
    }
  }
  if (from !== to || !(
    (sell === 'USDC' && buy === source.native) ||
    (sell === source.native && buy === 'USDC')
  )) return null

  const prefix = from === 'solana' ? '' : from + '/'
  return {
    // EVM swap quotes need a wallet. Leave those to the hosted form.
    preview: from === 'solana',
    label: `${sell} to ${buy} on ${source.name}`,
    path: `/swap/${prefix}${sell.toLowerCase()}/${buy.toLowerCase()}/#swap-workspace`,
  }
}
