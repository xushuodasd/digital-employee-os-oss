import { mappingPresets } from './modelMappingPresets';

export function MappingPresetField({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <label className="portal-console-field mc-template-field">
      市场模型模板
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">自定义</option>
        {mappingPresets.map(({ id, name }) => (
          <option value={id} key={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
