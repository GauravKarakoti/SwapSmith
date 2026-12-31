import type { NextApiRequest, NextApiResponse } from 'next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import handler from '../pages/api/compare-quote'

vi.mock('../lib/enhanced-csrf', () => ({ enhancedCSRFGuard: () => true }))
vi.mock('../lib/rate-limiter', () => ({ RATE_LIMITS: { swap: {} }, withRateLimit: () => false }))

const input = {
  depositCoin: 'usdc', depositNetwork: 'Base', depositAmount: '82.1300000',
  settleCoin: 'USDC', settleNetwork: 'Solana',
}
const bridge = {
  reviewUrl: '/bridge/base/usdc/solana/usdc/',
  amount: '82130000', minOut: '81410000', outAmount: '81500000', submitted: false,
  additionalSourceFee: { amount: '1000000000000000', decimals: 18, symbol: 'ETH' },
}

async function request(data: object, body: object = input) {
  const post = vi.fn().mockResolvedValue(Response.json({ state: 'available', data }))
  vi.stubGlobal('fetch', post)
  const req = { body, method: 'POST' } as NextApiRequest
  const res = {
    setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), end: vi.fn(),
  }
  await handler(req, res as unknown as NextApiResponse)
  return { post, res }
}

afterEach(() => vi.unstubAllGlobals())

describe('read-only comparison API', () => {
  it('uses integer USDC units, reports the extra fee and returns no transaction data', async () => {
    const { post, res } = await request(bridge)
    const [url, options] = post.mock.calls[0]
    expect(url).toBe('https://www.bitpont.com/api/v1/agent/bridge/quote')
    expect(options.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(JSON.parse(options.body)).toEqual({
      sourceChain: 'evm:8453', destinationChain: 'solana:mainnet', amount: '82130000',
      from: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      to: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', slippageBps: 50,
    })
    expect(res.json).toHaveBeenCalledWith({ minimum: '81.41', extraFee: '0.001 ETH', validForMs: 20000 })
  })

  it('sends a decimal sell amount and formats SOL in nine decimals', async () => {
    const { post, res } = await request({
      workspace: '/swap/usdc/sol/',
      quote: { amount: '82130000', outAmount: '1300000000', minOut: '1291234567', submitted: false },
    }, { ...input, depositNetwork: 'solana', settleCoin: 'SOL' })
    const [url, options] = post.mock.calls[0]
    expect(url).toBe('https://www.bitpont.com/api/v1/agent/swap/network-quote')
    expect(JSON.parse(options.body).amount).toBe('82.13')
    expect(res.json).toHaveBeenCalledWith({ minimum: '1.291234567', extraFee: null, validForMs: 20000 })
  })

  it.each([
    { depositAmount: '0' }, { depositAmount: '1.0000001' }, { depositAmount: '1e8' },
    { depositCoin: 'USDC.e' }, { wallet: 'extra' }, { settleCoin: 'ETH', settleNetwork: 'Base' },
  ])('does not forward unsupported input %j', async change => {
    const { post, res } = await request(bridge, { ...input, ...change })
    expect(res.status).toHaveBeenCalledWith(400)
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    { submitted: true }, { minOut: '0' }, { amount: '92' }, { expiresAt: 1 },
    { minOut: '90000000' }, { reviewUrl: '/another-market/' }, { warning: 'unavailable' },
  ])('rejects unusable results %j', async change => {
    const { res } = await request({ ...bridge, ...change })
    expect(res.status).toHaveBeenCalledWith(503)
    expect(res.json).not.toHaveBeenCalled()
  })
})
