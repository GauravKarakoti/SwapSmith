import type { ParsedCommand } from './parseUserCommand';

export interface LimitOrderNLConfig {
  asset: string;
  targetAsset?: string;
  price: number;
  condition: 'above' | 'below';
  amount?: number;
  amountType?: 'exact' | 'percentage';
}

const LIMIT_ORDER_PATTERNS = [
  /\b(buy|sell|convert|swap)\s+([A-Z]{2,10})?\s+(?:when|if)?\s+(?:price\s+)?(?:goes?\s+)?(above|below|drops?|rises?|>|<|hits?)\s*\$?(\d+(?:\.\d+)?[km]?)/i,
  /when\s+([A-Z]{2,10})\s+(drops?\s+below|goes?\s+below|hits?\s+below|<)\s*\$?(\d+(?:\.\d+)?[km]?)/i,
  /(?:sell|buy|convert)\s+(?:all|my)?\s+([A-Z]{2,10})?\s+(?:if|when)\s+([A-Z]{2,10})?\s+(?:is|price)?\s+(above|below|>|<)\s*\$?(\d+(?:\.\d+)?[km]?)/i,
];

const SCALING_SUFFIXES: Record<string, number> = { k: 1000, m: 1_000_000 };
const RESERVED_WORDS = new Set([
  'PRICE',
  'IF',
  'WHEN',
  'IS',
  'ABOVE',
  'BELOW',
  'HITS',
  'DROPS',
  'RISES',
  'BUY',
  'SELL',
  'CONVERT',
  'SWAP',
]);

function parseScaledPrice(rawPrice: string): number {
  const cleaned = rawPrice.toLowerCase().replace(/[^0-9.km]/g, '');
  if (!cleaned) return Number.NaN;
  const suffix = cleaned.slice(-1);
  const hasSuffix = Object.prototype.hasOwnProperty.call(SCALING_SUFFIXES, suffix);
  const numericPart = hasSuffix ? cleaned.slice(0, -1) : cleaned;
  const base = Number.parseFloat(numericPart);
  if (!Number.isFinite(base) || base <= 0) return Number.NaN;
  return hasSuffix ? base * SCALING_SUFFIXES[suffix]! : base;
}

export function detectLimitOrder(input: string): Partial<ParsedCommand> | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  for (const pattern of LIMIT_ORDER_PATTERNS) {
    const match = trimmed.match(pattern);
    if (!match) continue;

    const config: Partial<ParsedCommand> = { intent: 'limit_order' };
    const action = match[1]?.toLowerCase();
    const hasAction = Boolean(action && /^(buy|sell|convert|swap)$/.test(action));
    const asset = match[2]?.toUpperCase();
    const conditionWord = match[3] || match[5] || match[6];
    const priceStr = match[4] || match[7];

    if (!priceStr || !conditionWord) continue;

    const parsedTarget = parseScaledPrice(priceStr);
    if (!Number.isFinite(parsedTarget) || parsedTarget <= 0) continue;
    config.targetPrice = parsedTarget;

    if (/(above|>|rises?|hits?)/i.test(conditionWord)) {
      config.conditionOperator = 'gt';
    } else if (/(below|<|drops?)/i.test(conditionWord)) {
      config.conditionOperator = 'lt';
    } else {
      continue;
    }

    if (asset && !RESERVED_WORDS.has(asset)) {
      config.fromAsset = asset;
      if (hasAction) {
        // Check the action first so we only inspect the ticker immediately following the verb.
        const escapedAction = action!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const assetAfterAction = trimmed.match(
          new RegExp(`\\b${escapedAction}\\s+([A-Z]{2,10})\\b`, 'i')
        );
        const candidateTo = assetAfterAction?.[1]?.toUpperCase();
        if (candidateTo && !RESERVED_WORDS.has(candidateTo) && candidateTo !== asset) {
          config.toAsset = candidateTo;
        }
      }
    }

    if (config.fromAsset && config.conditionOperator && config.targetPrice) {
      return config;
    }
  }

  return null;
}
