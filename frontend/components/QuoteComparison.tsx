import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { csrfFetch } from '../lib/csrf-client'
import { comparisonMarket } from '../utils/comparisonMarket'
import type { QuoteData } from './SwapConfirmation'

function Preview({ quote }: { quote: QuoteData }) {
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [expires, setExpires] = useState(0)

  useEffect(() => {
    if (!expires) return
    const timer = setTimeout(() => setMessage('Estimate expired. Refresh to compare.'), expires - Date.now())
    return () => clearTimeout(timer)
  }, [expires])

  async function compare() {
    const { depositCoin, depositNetwork, settleCoin, settleNetwork, depositAmount } = quote
    setLoading(true)
    setExpires(0)
    setMessage('')
    try {
      const started = Date.now()
      const response = await csrfFetch('/api/compare-quote', {
        method: 'POST',
        body: JSON.stringify({ depositCoin, depositNetwork, settleCoin, settleNetwork, depositAmount }),
        signal: AbortSignal.timeout(12000),
      })
      if (!response.ok) throw new Error()
      const { minimum, extraFee, validForMs } = await response.json()
      const expiresAt = started + validForMs
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error()
      setExpires(expiresAt)
      setMessage(`Estimated minimum at 0.5% slippage: ${minimum} ${settleCoin.toUpperCase()}.` +
        (extraFee ? ` Additional source fee: ${extraFee}.` : '') + ' Gas may be extra.')
    } catch {
      setMessage('Estimate unavailable. You can still check this pair on Bitpont.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="mt-2 leading-5">
      <p>Requesting an estimate shares the pair, networks and amount with Bitpont.</p>
      <button type="button" className="font-medium text-blue-700 underline" disabled={loading} onClick={compare}>
        {loading ? 'Checking…' : `Estimate ${quote.depositAmount} ${quote.depositCoin.toUpperCase()} on Bitpont`}
      </button>
      <p role="status">{message}</p>
    </div>
  )
}

export default function QuoteComparison({ quote }: { quote: QuoteData }) {
  // Keep the deposit instructions exclusive once a shift has been issued.
  if (quote.depositAddress || quote.memo) return null
  const market = comparisonMarket(quote)
  if (!market) return null

  return (
    <details className="mt-2 text-xs text-gray-700">
      <summary className="cursor-pointer font-medium text-blue-700">Compare another quote</summary>
      <p className="mt-2 leading-5">
        {market.label}. Bitpont is a separate service and may charge a fee.
        Review the amount, fees and minimum received there before signing.
      </p>
      {market.preview && (
        <Preview key={`${market.path}:${quote.depositAmount}:${quote.id}`} quote={quote} />
      )}
      <a
        className="mt-2 inline-flex items-center gap-1 font-medium text-blue-700 underline"
        href={'https://www.bitpont.com' + market.path}
        target="_blank"
        rel="noopener noreferrer"
      >
        Check this pair on Bitpont <ExternalLink size={13} aria-hidden="true" />
      </a>
    </details>
  )
}
