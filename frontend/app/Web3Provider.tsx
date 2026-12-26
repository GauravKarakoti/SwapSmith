'use client'

import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { WagmiProvider, createConfig, http } from 'wagmi'
import { mainnet, polygon, arbitrum, avalanche, optimism, bsc, base, sepolia } from 'wagmi/chains'
import { injected } from 'wagmi/connectors'

const supportedChains = [
  mainnet,
  polygon,
  arbitrum,
  avalanche,
  optimism,
  bsc,
  base,
  sepolia,
] as const

function createWagmiConfig() {
  return createConfig({
    chains: supportedChains,
    connectors: [injected()],
    transports: {
      [mainnet.id]: http(process.env.NEXT_PUBLIC_ETHEREUM_RPC_URL || undefined),
      [polygon.id]: http(process.env.NEXT_PUBLIC_POLYGON_RPC_URL || undefined),
      [arbitrum.id]: http(process.env.NEXT_PUBLIC_ARBITRUM_RPC_URL || undefined),
      [avalanche.id]: http(process.env.NEXT_PUBLIC_AVALANCHE_RPC_URL || undefined),
      [optimism.id]: http(process.env.NEXT_PUBLIC_OPTIMISM_RPC_URL || undefined),
      [bsc.id]: http(process.env.NEXT_PUBLIC_BSC_RPC_URL || undefined),
      [base.id]: http(process.env.NEXT_PUBLIC_BASE_RPC_URL || undefined),
      [sepolia.id]: http(process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || undefined),
    },
    ssr: true,
  })
}

export default function Web3Provider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: 3,
            retryDelay: 1000,
          },
        },
      })
  )
  const [config] = useState(() => createWagmiConfig())

  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    </WagmiProvider>
  )
}