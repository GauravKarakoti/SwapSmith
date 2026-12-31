import { render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import QuoteComparison from '../components/QuoteComparison'
import SwapConfirmation, { type QuoteData } from '../components/SwapConfirmation'
import { csrfFetch } from '../lib/csrf-client'

vi.mock('../lib/csrf-client', () => ({ csrfFetch: vi.fn() }))

vi.mock('wagmi', () => ({
  useAccount: () => ({ isConnected: false }),
  useSwitchChain: () => ({}),
  useSendTransaction: () => ({}),
  usePublicClient: () => undefined,
}))
vi.mock('@/utils/sideshift-client', () => ({ getCoins: vi.fn() }))
vi.mock('@/utils/addressValidation', () => ({ validateDepositAddressForNetwork: vi.fn() }))
vi.mock('../components/TransactionSecurityScanner', () => ({ default: () => null }))
vi.mock('../components/CopyButton', () => ({
  default: ({ text }: { text: string }) => <button>Copy {text}</button>,
}))

const quote: QuoteData = {
  id: 'local-quote-id',
  depositCoin: 'usdc',
  depositNetwork: 'Base',
  settleCoin: 'USDC',
  settleNetwork: 'Solana',
  depositAmount: '82.13',
  settleAmount: '81.96',
  rate: '0.99793',
}

describe('quote-only comparison', () => {
  it('only requests an estimate on click, shows the extra fee and resets on amount changes', async () => {
    vi.mocked(csrfFetch).mockResolvedValueOnce(Response.json({
      minimum: '81.41', extraFee: '0.001 ETH', validForMs: 20000,
    }))
    const { rerender } = render(<QuoteComparison quote={quote} />)
    fireEvent.click(screen.getByText('Compare another quote'))
    expect(csrfFetch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Estimate 82.13/ }))
    expect(await screen.findByText(/81.41 USDC/)).toHaveTextContent('Additional source fee: 0.001 ETH')
    const [url, options] = vi.mocked(csrfFetch).mock.calls[0]
    expect(url).toBe('/api/compare-quote')
    expect(JSON.parse(String(options?.body))).toEqual({
      depositCoin: 'usdc', depositNetwork: 'Base', depositAmount: '82.13',
      settleCoin: 'USDC', settleNetwork: 'Solana',
    })
    rerender(<QuoteComparison quote={{ ...quote, depositAmount: '10' }} />)
    expect(screen.queryByText(/81.41 USDC/)).not.toBeInTheDocument()
  })

  it('keeps the original quote and manual review available when the estimate fails', async () => {
    vi.mocked(csrfFetch).mockRejectedValueOnce(new Error('timeout'))
    render(<SwapConfirmation quote={quote} />)
    fireEvent.click(screen.getByText('Compare another quote'))
    fireEvent.click(screen.getByRole('button', { name: /Estimate 82.13/ }))
    expect(await screen.findByText(/Estimate unavailable/)).toBeVisible()
    expect(screen.getByText('81.96')).toBeVisible()
    expect(screen.getByRole('link', { name: /on Bitpont/ })).toBeVisible()
  })

  it('leaves EVM swaps requiring a wallet to the hosted form', () => {
    render(<QuoteComparison quote={{ ...quote, settleNetwork: 'Base', settleCoin: 'ETH' }} />)
    fireEvent.click(screen.getByText('Compare another quote'))
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByRole('link')).toBeVisible()
  })

  it('replaces the optional comparison with the deposit address as soon as one is issued', () => {
    const { rerender } = render(<SwapConfirmation quote={quote} />)
    expect(screen.getByText('No deposit address yet. Do not send funds.')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Copy/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Compare another quote'))
    expect(screen.getByText(/USDC from Base to Solana/)).toBeVisible()
    rerender(<SwapConfirmation quote={{ ...quote, depositAddress: 'example' }} />)
    expect(screen.getByRole('button', { name: 'Copy example' })).toBeVisible()
    expect(screen.queryByText('Compare another quote')).not.toBeInTheDocument()
  })

  it.each([
    ['solana', 'SOL', 'solana', 'usdc', '/swap/sol/usdc/#swap-workspace'],
    ['base', 'usdc', 'Base', 'ETH', '/swap/base/usdc/eth/#swap-workspace'],
    ['Polygon', 'USDC', 'avalanche', 'usdc', '/bridge/polygon/usdc/avalanche/usdc/#bridgeTicket'],
    ['base', 'usdc', 'solana', 'USDC', '/bridge/base/usdc/solana/usdc/#bridgeTicket'],
  ])('links only the %s %s to %s %s market', (depositNetwork, depositCoin, settleNetwork, settleCoin, path) => {
    const pair = { ...quote, depositNetwork, depositCoin, settleNetwork, settleCoin }
    render(<QuoteComparison quote={pair} />)
    const summary = screen.getByText('Compare another quote')
    expect(summary.closest('details')).not.toHaveAttribute('open')
    fireEvent.click(summary)
    const link = screen.getByRole('link', { name: /on Bitpont/ })
    expect(link).toHaveAttribute('href', 'https://www.bitpont.com' + path)
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByText(/may charge a fee/)).toBeVisible()
  })

  it.each([
    { depositAddress: 'example' }, { memo: 'memo' },
    { settleNetwork: '' }, { settleNetwork: 'base' }, { depositNetwork: 'unknown' },
    { depositCoin: 'USDC.e' }, { settleCoin: 'SOL' }, { depositCoin: 'WETH', settleNetwork: 'base' },
    { depositNetwork: 'arbitrum/../base' }, { settleCoin: 'USDC?amount=5' },
  ])('omits unsupported routes and issued deposits: %j', change => {
    const { container } = render(<QuoteComparison quote={{ ...quote, ...change }} />)
    expect(container).toBeEmptyDOMElement()
  })
})
