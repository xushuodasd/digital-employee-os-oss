import { useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import type { ModelCapability, ModelUnit } from '../api/modelOperations';
import { AdvancedModelCustomerRates } from './AdvancedModelCustomerRates';
import {
  capabilityLabels,
  isTokenPriceUnit,
  modelPriceUnits,
  pricePattern,
  type PriceDraft,
} from './modelOperationForm';
import './model-customer-pricing.css';

const tokenRates = [
  { unit: 'input_tokens_1k', label: '输入价格（点 / 1M Token）' },
  { unit: 'output_tokens_1k', label: '输出价格（点 / 1M Token）' },
] as const;
type TokenRateUnit = (typeof tokenRates)[number]['unit'];

export type CustomerPricingHandle = {
  editCapability: (capability: ModelCapability, advanced?: boolean, unit?: ModelUnit) => void;
};

type Props = {
  capabilities: ModelCapability[];
  prices: PriceDraft[];
  error: string;
  onChange: (prices: PriceDraft[]) => void;
  ref?: Ref<CustomerPricingHandle>;
};

function instantRate(prices: PriceDraft[], capability: ModelCapability, unit: TokenRateUnit) {
  return prices.find(
    (price) => price.capability === capability && price.unit === unit && !price.effectiveAt,
  );
}

function scheduledRate(
  prices: PriceDraft[],
  capability: ModelCapability,
  unit: TokenRateUnit,
  now: number,
) {
  return prices
    .filter(
      (price) =>
        price.capability === capability &&
        price.unit === unit &&
        Boolean(price.amount.trim()) &&
        price.effectiveAt &&
        Date.parse(price.effectiveAt) <= now,
    )
    .sort((a, b) => Date.parse(b.effectiveAt) - Date.parse(a.effectiveAt))[0];
}

export function ModelCustomerPricing({ capabilities, prices, error, onChange, ref }: Props) {
  const [advanced, setAdvanced] = useState(false);
  const [filter, setFilter] = useState<ModelCapability | ''>('');
  const [focusRequest, setFocusRequest] = useState<{
    capability: ModelCapability;
    unit?: ModelUnit;
  } | null>(null);
  const section = useRef<HTMLElement>(null);
  const titleId = useId();
  const now = Date.now();
  const allCapabilities = Array.from(
    new Set([...capabilities, ...prices.map((price) => price.capability)]),
  );

  function openAdvanced(capability: ModelCapability | '') {
    setFilter(capability);
    setAdvanced(true);
  }

  useImperativeHandle(ref, () => ({
    editCapability(capability, forceAdvanced = false, unit) {
      if (
        forceAdvanced ||
        advanced ||
        !capabilities.includes(capability) ||
        !modelPriceUnits(capability).some(isTokenPriceUnit) ||
        tokenRates.some(({ unit }) => scheduledRate(prices, capability, unit, now))
      ) {
        openAdvanced(capability);
      } else {
        setAdvanced(false);
      }
      setFocusRequest({ capability, unit });
    },
  }));

  useLayoutEffect(() => {
    if (!focusRequest) return;
    const root = section.current;
    const inputs = Array.from(
      root?.querySelectorAll<HTMLInputElement>(
        `[data-rate-capability="${focusRequest.capability}"] input`,
      ) ?? [],
    );
    const target = advanced
      ? root?.querySelector<HTMLElement>('[data-rate-filter]')
      : (inputs.find((input) => input.dataset.priceUnit === focusRequest.unit) ??
        inputs.find((input) => !input.readOnly && !input.value.trim()) ??
        inputs[0]);
    target?.focus();
  }, [advanced, focusRequest]);

  function changeTokenRate(capability: ModelCapability, unit: TokenRateUnit, amount: string) {
    const existing = instantRate(prices, capability, unit);
    if (existing) {
      onChange(
        amount.trim()
          ? prices.map((price) => (price === existing ? { ...price, amount } : price))
          : prices.filter((price) => price !== existing),
      );
    } else if (amount.trim()) {
      onChange([
        ...prices,
        { capability, unit, amount, currency: 'CNY', cnyRate: '', effectiveAt: '' },
      ]);
    }
  }

  return (
    <section className="mc-customer-pricing" ref={section} aria-labelledby={titleId}>
      <div className="mc-customer-pricing__heading">
        <h3 id={titleId}>客户定价</h3>
        <button
          className="portal-console-button"
          type="button"
          onClick={() => {
            setFocusRequest(null);
            if (advanced) setAdvanced(false);
            else openAdvanced('');
          }}
        >
          {advanced ? '返回常用定价' : '高级费率'}
        </button>
      </div>
      {error && (
        <p className="portal-console-error" role="alert">
          {error}
        </p>
      )}
      {advanced ? (
        <AdvancedModelCustomerRates
          capabilities={capabilities}
          prices={prices}
          capability={filter}
          onSelectCapability={(capability) => setFilter(capability)}
          onChange={onChange}
        />
      ) : (
        <>
          <p className="mc-customer-pricing__intro">
            价格以点数计。填 0 表示免费，留空表示未设置。
          </p>
          <div className="mc-customer-pricing__grid">
            {capabilities.some((capability) =>
              modelPriceUnits(capability).some(isTokenPriceUnit),
            ) && (
              <div className="mc-customer-pricing__columns" aria-hidden="true">
                <span>能力</span>
                {tokenRates.map(({ unit, label }) => (
                  <span key={unit}>{label}</span>
                ))}
              </div>
            )}
            {allCapabilities.map((capability) => {
              const supportsTokens = modelPriceUnits(capability).some(isTokenPriceUnit);
              const capabilityPrices = prices.filter((price) => price.capability === capability);
              const pending = capabilityPrices.filter((price) => !price.amount.trim()).length;
              const extraRates = capabilityPrices.filter(
                (price) =>
                  price.effectiveAt ||
                  !isTokenPriceUnit(price.unit) ||
                  !capabilities.includes(capability),
              ).length;
              const useAdvanced = !supportsTokens || !capabilities.includes(capability);
              return (
                <div
                  className="mc-customer-pricing__row"
                  key={capability}
                  data-rate-capability={capability}
                >
                  <div className="mc-customer-pricing__capability">
                    <strong>{capabilityLabels[capability]}</strong>
                    {capability === 'image_understanding' && <small>也可按张计价</small>}
                    {(useAdvanced ||
                      extraRates > 0 ||
                      pending > 0 ||
                      capability === 'image_understanding') && (
                      <button
                        className="model-console-link mc-customer-pricing__advanced-link"
                        type="button"
                        aria-label={`管理${capabilityLabels[capability]}费率`}
                        onClick={() => {
                          openAdvanced(capability);
                          setFocusRequest({ capability });
                        }}
                      >
                        {pending
                          ? `${pending} 项待填写`
                          : extraRates
                            ? `查看其他费率（${extraRates}）`
                            : '管理费率'}
                      </button>
                    )}
                  </div>
                  {useAdvanced ? (
                    <span className="mc-customer-pricing__details">
                      {capabilities.includes(capability)
                        ? '请在高级费率中管理计量单位和价格。'
                        : '该能力当前未启用。'}
                    </span>
                  ) : (
                    tokenRates.map(({ unit, label }) => {
                      const scheduled = scheduledRate(prices, capability, unit, now);
                      const price = scheduled ?? instantRate(prices, capability, unit);
                      const fieldLabel =
                        capability === 'chat' ? label : capabilityLabels[capability] + label;
                      return (
                        <div className="mc-customer-pricing__price-field" key={unit}>
                          <label className="portal-console-field">
                            <span className="mc-customer-pricing__inline-label">{label}</span>
                            <input
                              aria-label={fieldLabel}
                              className="mc-customer-pricing__token-price"
                              data-price-unit={unit}
                              inputMode="decimal"
                              pattern={pricePattern(unit)}
                              placeholder="未设置"
                              readOnly={Boolean(scheduled)}
                              value={price?.amount ?? ''}
                              onChange={(event) =>
                                changeTokenRate(capability, unit, event.target.value)
                              }
                            />
                          </label>
                          {scheduled && (
                            <small
                              className="mc-customer-pricing__price-hint"
                              title={scheduled.effectiveAt}
                            >
                              当前使用排期费率
                            </small>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              );
            })}
            {!allCapabilities.length && (
              <p className="mc-customer-pricing__intro">请先选择模型能力。</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
