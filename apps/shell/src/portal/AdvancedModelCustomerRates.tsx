import { useState } from 'react';
import type { ModelCapability, ModelUnit } from '../api/modelOperations';
import { ModelField } from './ModelOperationFields';
import {
  capabilityLabels,
  defaultPriceUnit,
  modelPriceUnits,
  pricePattern,
  priceUnitLabels,
  timestampPattern,
  type PriceDraft,
} from './modelOperationForm';

type Props = {
  capabilities: ModelCapability[];
  prices: PriceDraft[];
  capability: ModelCapability | '';
  onSelectCapability: (capability: ModelCapability | '') => void;
  onChange: (prices: PriceDraft[]) => void;
};

function capabilityChoices(capabilities: ModelCapability[], prices: PriceDraft[]) {
  return Array.from(new Set([...capabilities, ...prices.map((price) => price.capability)]));
}

function unitChoices(price: PriceDraft): ModelUnit[] {
  const allowed = modelPriceUnits(price.capability);
  return allowed.includes(price.unit) ? allowed : [...allowed, price.unit];
}

function rateHint(price: PriceDraft) {
  if (!price.amount.trim()) return '待填写点数';
  if (!price.effectiveAt.trim()) return Number(price.amount) === 0 ? '即时免费' : '即时生效';
  const timestamp = Date.parse(price.effectiveAt);
  if (!Number.isFinite(timestamp)) return '生效时间格式待核对';
  return timestamp > Date.now() ? '已预约' : '已生效';
}

export function AdvancedModelCustomerRates({
  capabilities,
  prices,
  capability,
  onSelectCapability,
  onChange,
}: Props) {
  const [newEffectiveAt, setNewEffectiveAt] = useState('');
  const choices = capabilityChoices(capabilities, prices);
  const visiblePrices = prices.flatMap((price, index) =>
    !capability || price.capability === capability ? [{ price, index }] : [],
  );
  const addCapability = capability
    ? capabilities.find((entry) => entry === capability)
    : capabilities[0];
  const nextUnit =
    addCapability &&
    [defaultPriceUnit(addCapability), ...modelPriceUnits(addCapability)].find(
      (unit) =>
        !prices.some(
          (price) =>
            price.capability === addCapability && price.unit === unit && !price.effectiveAt,
        ),
    );
  const needsSchedule = Boolean(addCapability && !nextUnit);
  const mayAddSchedule =
    new RegExp(timestampPattern).test(newEffectiveAt) &&
    Number.isFinite(Date.parse(newEffectiveAt));

  function update(index: number, change: Partial<PriceDraft>) {
    onChange(
      prices.map((price, position) => (position === index ? { ...price, ...change } : price)),
    );
  }

  function addRate() {
    if (!addCapability || (needsSchedule && !mayAddSchedule)) return;
    onChange([
      ...prices,
      {
        capability: addCapability,
        unit: nextUnit ?? defaultPriceUnit(addCapability),
        amount: '',
        currency: 'CNY',
        cnyRate: '',
        effectiveAt: needsSchedule ? newEffectiveAt : '',
      },
    ]);
    setNewEffectiveAt('');
  }

  return (
    <div className="mc-customer-pricing__advanced" role="group" aria-label="高级客户费率">
      <p className="mc-customer-pricing__intro">
        日期采用 ISO 8601 格式并包含时区，生效时间留空表示即时生效。
      </p>
      <div className="mc-customer-pricing__toolbar">
        <label className="portal-console-field mc-customer-pricing__filter-field">
          筛选能力
          <select
            data-rate-filter="true"
            className="mc-customer-pricing__filter"
            value={capability}
            onChange={(event) => {
              setNewEffectiveAt('');
              onSelectCapability(event.target.value as ModelCapability | '');
            }}
          >
            <option value="">全部能力</option>
            {choices.map((item) => (
              <option key={item} value={item}>
                {capabilityLabels[item]}
              </option>
            ))}
          </select>
        </label>
        {needsSchedule && (
          <div className="mc-customer-pricing__schedule-field">
            <ModelField
              label="新排期费率的生效时间"
              pattern={timestampPattern}
              placeholder="2026-12-01T00:00:00+08:00"
              value={newEffectiveAt}
              onChange={(event) => setNewEffectiveAt(event.target.value)}
            />
          </div>
        )}
        <button
          className="portal-console-button mc-customer-pricing__add"
          type="button"
          disabled={!addCapability || (needsSchedule && !mayAddSchedule)}
          onClick={addRate}
        >
          {needsSchedule ? '添加排期费率' : '添加费率'}
        </button>
      </div>
      {visiblePrices.length ? (
        <div className="mc-customer-pricing__records">
          {visiblePrices.map(({ price, index }) => (
            <div
              className="mc-customer-pricing__record"
              key={index}
              role="group"
              aria-label={`费率 ${index + 1}：${capabilityLabels[price.capability]}`}
            >
              <label className="portal-console-field mc-customer-pricing__record-capability">
                能力
                <select
                  value={price.capability}
                  onChange={(event) => {
                    const next = event.target.value as ModelCapability;
                    update(index, {
                      capability: next,
                      unit: modelPriceUnits(next).includes(price.unit)
                        ? price.unit
                        : defaultPriceUnit(next),
                    });
                    if (capability) onSelectCapability(next);
                  }}
                >
                  {choices.map((item) => (
                    <option key={item} value={item}>
                      {capabilityLabels[item]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="portal-console-field mc-customer-pricing__record-unit">
                计量单位
                <select
                  value={price.unit}
                  onChange={(event) => update(index, { unit: event.target.value as ModelUnit })}
                >
                  {unitChoices(price).map((unit) => (
                    <option key={unit} value={unit}>
                      {priceUnitLabels[unit]}
                    </option>
                  ))}
                </select>
              </label>
              <div className="mc-customer-pricing__price-field mc-customer-pricing__record-amount">
                <ModelField
                  className="mc-customer-pricing__amount"
                  label="单位点数"
                  required
                  inputMode="decimal"
                  pattern={pricePattern(price.unit)}
                  value={price.amount}
                  onChange={(event) => update(index, { amount: event.target.value })}
                />
              </div>
              <div className="mc-customer-pricing__price-field mc-customer-pricing__record-effective">
                <ModelField
                  className="mc-customer-pricing__effective"
                  label="生效时间"
                  pattern={timestampPattern}
                  placeholder="即时生效"
                  title="格式示例 2026-12-01T00:00:00+08:00"
                  value={price.effectiveAt}
                  onChange={(event) => update(index, { effectiveAt: event.target.value })}
                />
              </div>
              <button
                className="portal-console-button mc-customer-pricing__remove"
                type="button"
                aria-label={`移除费率 ${index + 1}`}
                onClick={() => onChange(prices.filter((_, position) => position !== index))}
              >
                移除
              </button>
              <p className="mc-customer-pricing__price-hint">{rateHint(price)}</p>
            </div>
          ))}
        </div>
      ) : (
        <p className="mc-customer-pricing__empty">
          {capability ? `「${capabilityLabels[capability]}」暂无客户费率。` : '暂无客户费率。'}
        </p>
      )}
    </div>
  );
}
