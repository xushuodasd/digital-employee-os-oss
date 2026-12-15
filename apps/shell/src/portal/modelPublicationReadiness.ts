import type { ModelCapability, ModelProtocol } from '../api/modelOperations';
import { type PriceDraft, modelPriceUnits, retailPrice } from './modelOperationForm';

// Match the gateway's protocol-level probe support. A capability still needs a successful probe.
export function canTestModelCapability(protocol: ModelProtocol, capability: ModelCapability) {
  if (protocol === 'minimax' || capability === 'video_generation') {
    return protocol === 'minimax' && capability === 'video_generation';
  }
  if (protocol === 'openai_compatible') {
    return capability === 'chat' || capability === 'tools' || capability === 'image_understanding';
  }
  switch (capability) {
    case 'video_understanding':
      return protocol === 'qwen';
    case 'image_generation':
      return protocol !== 'deepseek';
    case 'speech':
      return protocol !== 'openai';
    default:
      return true;
  }
}

export function hasEffectiveModelPrice(
  capability: ModelCapability,
  prices: PriceDraft[],
  now: number,
) {
  const effectiveUnits = prices
    .filter(
      (price) =>
        price.capability === capability &&
        modelPriceUnits(price.capability).includes(price.unit) &&
        (!price.effectiveAt || Date.parse(price.effectiveAt) <= now),
    )
    .flatMap((price) => {
      try {
        return [retailPrice(price).unit];
      } catch {
        return [];
      }
    });
  if (capability !== 'chat') return effectiveUnits.length > 0;
  const input = effectiveUnits.includes('input_tokens_1k');
  const output = effectiveUnits.includes('output_tokens_1k');
  return (input && output) || (!input && !output && effectiveUnits.includes('call'));
}
