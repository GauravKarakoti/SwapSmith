/**
 * Bridge Adapters Index
 */

import {
  BaseBridgeAdapter,
  type BridgeQuote,
  type BridgeOrder,
  type BridgeQuoteRequest,
  type BridgeOrderRequest,
} from './base-bridge-adapter';
import { AcrossAdapter, createAcrossAdapter } from './across-adapter';
import { StargateAdapter, createStargateAdapter } from './stargate-adapter';
import { LayerZeroAdapter, createLayerZeroAdapter } from './layerzero-adapter';
import { WormholeAdapter, createWormholeAdapter } from './wormhole-adapter';

export {
  BaseBridgeAdapter,
  AcrossAdapter,
  StargateAdapter,
  LayerZeroAdapter,
  WormholeAdapter,
  createAcrossAdapter,
  createStargateAdapter,
  createLayerZeroAdapter,
  createWormholeAdapter,
};

export type { BridgeQuote, BridgeOrder, BridgeQuoteRequest, BridgeOrderRequest };

const ADAPTER_FACTORIES: Record<string, () => BaseBridgeAdapter> = {
  across: createAcrossAdapter,
  stargate: createStargateAdapter,
  layerzero: createLayerZeroAdapter,
  wormhole: createWormholeAdapter,
};

export function createAllAdapters(): Map<string, BaseBridgeAdapter> {
  const adapters = new Map<string, BaseBridgeAdapter>();
  for (const [name, factory] of Object.entries(ADAPTER_FACTORIES)) {
    adapters.set(name, factory());
  }
  return adapters;
}

export function createAdapter(bridgeName: string): BaseBridgeAdapter | null {
  const factory = ADAPTER_FACTORIES[bridgeName.toLowerCase()];
  return factory ? factory() : null;
}
