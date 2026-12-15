import type { InputHTMLAttributes } from 'react';
import type { ModelCapability, ModelUnit } from '../api/modelOperations';
import {
  capabilityLabels,
  decimalPattern,
  defaultPriceUnit,
  modelPriceUnits,
  timestampPattern,
  type PriceDraft,
  pricePattern,
  priceUnitLabels,
  units,
} from './modelOperationForm';

export function ModelField({
  label,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="portal-console-field">
      {label}
      <input {...props} />
    </label>
  );
}

export function CapabilityChoices({
  options,
  value,
  onChange,
}: {
  options: ModelCapability[];
  value: ModelCapability[];
  onChange: (next: ModelCapability[]) => void;
}) {
  return (
    <fieldset className="portal-console-form">
      <legend>模型能力</legend>
      <div className="portal-model-capabilities">
        {options.map((capability) => (
          <label key={capability}>
            <input
              type="checkbox"
              checked={value.includes(capability)}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...value, capability]
                    : value.filter((item) => item !== capability),
                )
              }
            />{' '}
            {capabilityLabels[capability]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function PriceEditor({
  prices,
  capabilities,
  onChange,
  wholesale = false,
}: {
  prices: PriceDraft[];
  capabilities: ModelCapability[];
  onChange: (next: PriceDraft[]) => void;
  wholesale?: boolean;
}) {
  function update(index: number, change: Partial<PriceDraft>) {
    onChange(
      prices.map((price, position) => (position === index ? { ...price, ...change } : price)),
    );
  }

  return (
    <fieldset className="portal-console-form">
      <legend>{wholesale ? '上游成本价' : '客户点数价'}</legend>
      {prices.map((price, index) => (
        <fieldset className="portal-console-form" key={index}>
          <legend>费率 {index + 1}</legend>
          <div className="portal-console-field-row">
            <label className="portal-console-field">
              能力
              <select
                value={price.capability}
                onChange={(event) => {
                  const capability = event.target.value as ModelCapability;
                  update(index, { capability, unit: defaultPriceUnit(capability) });
                }}
              >
                {Array.from(new Set([...capabilities, price.capability])).map((capability) => (
                  <option key={capability} value={capability}>
                    {capabilityLabels[capability]}
                  </option>
                ))}
              </select>
            </label>
            <label className="portal-console-field">
              计量单位
              <select
                value={price.unit}
                onChange={(event) => update(index, { unit: event.target.value as ModelUnit })}
              >
                {(price.capability === 'video_generation'
                  ? modelPriceUnits(price.capability)
                  : units.filter((unit) => !unit.startsWith('video_') || unit === price.unit)
                ).map((unit) => (
                  <option key={unit} value={unit}>
                    {priceUnitLabels[unit]}
                  </option>
                ))}
              </select>
            </label>
            <ModelField
              label={wholesale ? '单位成本' : '单位点数'}
              required
              inputMode="decimal"
              pattern={pricePattern(price.unit)}
              value={price.amount}
              onChange={(event) => update(index, { amount: event.target.value })}
            />
            {wholesale && (
              <ModelField
                label="币种"
                required
                maxLength={3}
                pattern="[A-Za-z]{3}"
                placeholder="CNY"
                value={price.currency}
                onChange={(event) => update(index, { currency: event.target.value })}
              />
            )}
            {wholesale && price.currency.toUpperCase() !== 'CNY' && (
              <ModelField
                label="每单位外币折合人民币"
                inputMode="decimal"
                pattern={decimalPattern}
                value={price.cnyRate}
                onChange={(event) => update(index, { cnyRate: event.target.value })}
              />
            )}
            <ModelField
              label="生效时间（留空即时生效）"
              pattern={timestampPattern}
              placeholder="2026-12-01T00:00:00+08:00"
              value={price.effectiveAt}
              onChange={(event) => update(index, { effectiveAt: event.target.value })}
            />
          </div>
          <button
            className="portal-console-button"
            type="button"
            onClick={() => onChange(prices.filter((_, row) => row !== index))}
          >
            移除费率 {index + 1}
          </button>
        </fieldset>
      ))}
      <button
        className="portal-console-button"
        type="button"
        disabled={capabilities.length === 0}
        onClick={() => {
          const capability = capabilities[0];
          if (!capability) return;
          onChange([
            ...prices,
            {
              capability,
              unit: defaultPriceUnit(capability),
              amount: '',
              currency: 'CNY',
              cnyRate: '',
              effectiveAt: '',
            },
          ]);
        }}
      >
        {wholesale ? '添加上游费率' : '添加客户费率'}
      </button>
    </fieldset>
  );
}
