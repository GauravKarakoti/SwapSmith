import type { NextApiRequest, NextApiResponse } from 'next'
import { formatUnits, parseUnits } from 'viem'
import { z } from 'zod'
import { enhancedCSRFGuard } from '../../lib/enhanced-csrf'
import { RATE_LIMITS, withRateLimit } from '../../lib/rate-limiter'
import { comparisonMarket } from '../../utils/comparisonMarket'

// Only native USDC and SOL. Never accept token addresses, URLs or wallets from a request.
const usdc = new Map([
  ['solana', ['solana:mainnet', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v']],
  ['base', ['evm:8453', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913']],
  ['ethereum', ['evm:1', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48']],
  ['arbitrum', ['evm:42161', '0xaf88d065e77c8cc2239327c5edb3a432268e5831']],
  ['avalanche', ['evm:43114', '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e']],
  ['polygon', ['evm:137', '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359']],
])
const sol = 'So11111111111111111111111111111111111111112'
const input = z.object({
  depositNetwork: z.string().toLowerCase(),
  settleNetwork: z.string().toLowerCase(),
  depositCoin: z.string().toUpperCase(),
  settleCoin: z.string().toUpperCase(),
  depositAmount: z.string().regex(/^\d{1,15}(?:\.\d{1,18})?$/),
}).strict()
const units = z.string().regex(/^\d{1,32}$/)
const estimate = z.object({
  submitted: z.literal(false),
  amount: units,
  minOut: units,
  outAmount: units,
  expiresAt: z.number().nullish(),
  additionalSourceFee: z.object({
    amount: units,
    decimals: z.number().int().min(0).max(18),
    symbol: z.string().regex(/^[A-Za-z0-9]{1,12}$/),
  }).nullish(),
})

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') return res.status(405).end()
  if (!enhancedCSRFGuard(req, res) || withRateLimit(req, res, RATE_LIMITS.swap)) return

  const request = input.safeParse(req.body)
  if (!request.success) return res.status(400).end()
  const pair = request.data
  const market = comparisonMarket(pair)
  const source = usdc.get(pair.depositNetwork)
  const destination = usdc.get(pair.settleNetwork)
  if (!market?.preview || !source || !destination) return res.status(400).end()

  // The bridge expects base units. Swap quotes take a decimal string.
  const decimals = pair.depositCoin === 'SOL' ? 9 : 6
  const amount = pair.depositAmount.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  if ((amount.split('.')[1]?.length ?? 0) > decimals) return res.status(400).end()
  const raw = parseUnits(amount, decimals)
  if (raw <= 0n) return res.status(400).end()
  const bridge = pair.depositNetwork !== pair.settleNetwork
  const from = pair.depositCoin === 'SOL' ? sol : source[1]
  const to = pair.settleCoin === 'SOL' ? sol : destination[1]
  const endpoint = bridge ? 'bridge/quote' : 'swap/network-quote'
  const params = bridge
    ? { sourceChain: source[0], destinationChain: destination[0], amount: raw.toString() }
    : { network: 'solana', amount }

  try {
    const response = await fetch('https://www.bitpont.com/api/v1/agent/' + endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...params, from, to, slippageBps: 50 }),
      redirect: 'error',
      signal: AbortSignal.timeout(9000),
    })
    if (!response.ok) return res.status(503).end()
    const { state, data } = await response.json()
    const path = bridge ? data.reviewUrl : data.workspace
    const result = estimate.safeParse(bridge ? data : data.quote)
    if (state !== 'available' || data.warning || path !== market.path.split('#')[0] || !result.success) {
      return res.status(503).end()
    }
    const { amount: quoted, minOut, outAmount, expiresAt, additionalSourceFee: fee } = result.data
    const validForMs = Math.min(20_000, (expiresAt ?? Infinity) - Date.now())
    if (quoted !== raw.toString() || BigInt(minOut) <= 0n || BigInt(minOut) > BigInt(outAmount) || validForMs <= 0) {
      return res.status(503).end()
    }

    return res.status(200).json({
      minimum: formatUnits(BigInt(minOut), pair.settleCoin === 'SOL' ? 9 : 6),
      extraFee: fee ? formatUnits(BigInt(fee.amount), fee.decimals) + ' ' + fee.symbol : null,
      validForMs,
    })
  } catch {
    return res.status(503).end()
  }
}
