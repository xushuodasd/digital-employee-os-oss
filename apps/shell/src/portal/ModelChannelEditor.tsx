import { useState, type FormEvent } from 'react';
import type {
  ModelChannel,
  ModelCredential,
  ModelEndpoint,
  ModelProtocol,
  ModelRoute,
} from '../api/modelOperations';
import { newId } from '../shell/id';
import { ModelField } from './ModelOperationFields';
import { protocolLabels } from './modelOperationForm';

type ChannelProps = {
  saved: ModelChannel;
  bindings: ReadonlyArray<Pick<ModelRoute, 'endpointId' | 'credentialId'>>;
  busy: boolean;
  onSave: (channel: ModelChannel) => void;
  onRotate: (credentialId: string, secret: string) => void;
};

function CredentialKey({
  credential,
  busy,
  onRotate,
}: {
  credential: ModelCredential;
  busy: boolean;
  onRotate: ChannelProps['onRotate'];
}) {
  function rotate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const secret = String(new FormData(form).get('apiKey') ?? '').trim();
    if (!secret) return;
    form.reset();
    onRotate(credential.id, secret);
  }

  return (
    <form className="portal-console-form" onSubmit={rotate} autoComplete="off">
      <fieldset className="portal-console-form" disabled={busy}>
        <legend>
          {credential.label}（{credential.configured ? '已存储' : '待录入'}
          {credential.disabled ? '，已停用' : ''}）
        </legend>
        <ModelField
          label={`${credential.label} 的新 API Key`}
          type="password"
          name="apiKey"
          autoComplete="new-password"
          required
          maxLength={4_096}
          spellCheck={false}
        />
        <button className="portal-console-button" type="submit">
          {credential.configured ? '替换 API Key' : '存储 API Key'}
        </button>
      </fieldset>
    </form>
  );
}

export function ModelChannelEditor({ saved, bindings, busy, onSave, onRotate }: ChannelProps) {
  const [channel, setChannel] = useState(saved);
  const keysForRotation = saved.credentials.filter((credential) =>
    channel.credentials.some(({ id }) => id === credential.id),
  );
  const removed = [
    ...saved.credentials
      .filter((item) => !channel.credentials.some(({ id }) => id === item.id))
      .map((item) => `凭据 ${item.label}（${item.id}）`),
    ...saved.endpoints
      .filter((item) => !channel.endpoints.some(({ id }) => id === item.id))
      .map((item) => `地址 ${item.url}`),
  ];
  function change(input: Partial<ModelChannel>) {
    setChannel((previous) => ({ ...previous, ...input }));
  }

  function updateEndpoint(index: number, next: Partial<ModelEndpoint>) {
    change({
      endpoints: channel.endpoints.map((endpoint, position) =>
        index === position ? { ...endpoint, ...next } : endpoint,
      ),
    });
  }

  function updateCredential(index: number, next: Partial<ModelCredential>) {
    change({
      credentials: channel.credentials.map((credential, position) =>
        index === position ? { ...credential, ...next } : credential,
      ),
    });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (removed.length && !window.confirm(`删除以下已保存的连接设置？\n${removed.join('\n')}`)) {
      return;
    }
    onSave({
      ...channel,
      name: channel.name.trim(),
      region: channel.protocol === 'qwen' ? channel.region?.trim() || undefined : undefined,
      workspace: channel.protocol === 'qwen' ? channel.workspace?.trim() || undefined : undefined,
      endpoints: channel.endpoints.map((endpoint) => ({ ...endpoint, url: endpoint.url.trim() })),
      credentials: channel.credentials.map((credential) => ({
        ...credential,
        label: credential.label.trim(),
      })),
    });
  }

  const settings = (
    <form className="portal-console-form" onSubmit={save}>
      <fieldset className="portal-console-form" disabled={busy}>
        <legend>连接设置</legend>
        <div className="portal-console-field-row">
          <ModelField
            label="供应商名称"
            required
            maxLength={128}
            value={channel.name}
            onChange={(event) => change({ name: event.target.value })}
          />
          <label className="portal-console-field">
            供应商协议
            <select
              value={channel.protocol}
              disabled={saved.credentials.some((credential) => credential.configured)}
              onChange={(event) => change({ protocol: event.target.value as ModelProtocol })}
            >
              {Object.entries(protocolLabels).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {channel.protocol === 'qwen' && (
            <>
              <ModelField
                label="地域"
                placeholder="cn-beijing"
                value={channel.region ?? ''}
                onChange={(event) => change({ region: event.target.value })}
              />
              <ModelField
                label="工作空间"
                value={channel.workspace ?? ''}
                onChange={(event) => change({ workspace: event.target.value })}
              />
            </>
          )}
        </div>
        <fieldset className="portal-console-form">
          <legend>接入地址</legend>
          {channel.endpoints.map((endpoint, index) => {
            const persisted = saved.endpoints.some((entry) => entry.id === endpoint.id);
            const referenced = bindings.some((binding) => binding.endpointId === endpoint.id);
            return (
              <fieldset className="portal-console-form" key={endpoint.id}>
                <legend>地址 {index + 1}</legend>
                <ModelField
                  label="接入地址 URL"
                  required
                  type="url"
                  placeholder="https://"
                  readOnly={persisted}
                  value={endpoint.url}
                  onChange={(event) => updateEndpoint(index, { url: event.target.value })}
                />
                <button
                  className="portal-console-button"
                  type="button"
                  disabled={
                    referenced ||
                    channel.credentials.some((item) => item.endpointId === endpoint.id)
                  }
                  onClick={() =>
                    change({
                      endpoints: channel.endpoints.filter((entry) => entry.id !== endpoint.id),
                    })
                  }
                >
                  移除地址 {index + 1}
                </button>
              </fieldset>
            );
          })}
          <button
            className="portal-console-button"
            type="button"
            onClick={() => change({ endpoints: [...channel.endpoints, { id: newId(), url: '' }] })}
          >
            添加接入地址
          </button>
        </fieldset>
        <fieldset className="portal-console-form">
          <legend>凭据</legend>
          {channel.credentials.map((credential, index) => {
            const persisted = saved.credentials.some((entry) => entry.id === credential.id);
            const referenced = bindings.some((binding) => binding.credentialId === credential.id);
            return (
              <fieldset className="portal-console-form" key={credential.id}>
                <legend>凭据 {index + 1}</legend>
                <div className="portal-console-field-row">
                  <ModelField
                    required
                    label="凭据标签"
                    maxLength={128}
                    value={credential.label}
                    onChange={(event) => updateCredential(index, { label: event.target.value })}
                  />
                  <label className="portal-console-field">
                    凭据所属地址
                    <select
                      required
                      value={credential.endpointId}
                      disabled={persisted}
                      onChange={(event) =>
                        updateCredential(index, { endpointId: event.target.value })
                      }
                    >
                      {channel.endpoints.map((entry, position) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.url || `地址 ${position + 1}`}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="portal-model-check">
                  <input
                    type="checkbox"
                    checked={Boolean(credential.disabled)}
                    onChange={(event) =>
                      updateCredential(index, { disabled: event.target.checked })
                    }
                  />{' '}
                  停用凭据
                </label>
                <button
                  className="portal-console-button"
                  type="button"
                  disabled={referenced}
                  onClick={() =>
                    change({
                      credentials: channel.credentials.filter(
                        (entry) => entry.id !== credential.id,
                      ),
                    })
                  }
                >
                  移除凭据 {index + 1}
                </button>
                {referenced && (
                  <p className="portal-console-muted">此凭据仍被上游模型或模型映射使用。</p>
                )}
              </fieldset>
            );
          })}
          <button
            className="portal-console-button"
            type="button"
            disabled={channel.endpoints.length === 0}
            onClick={() => {
              const endpoint = channel.endpoints[0];
              if (!endpoint) return;
              change({
                credentials: [
                  ...channel.credentials,
                  { id: newId(), endpointId: endpoint.id, label: '' },
                ],
              });
            }}
          >
            添加凭据
          </button>
        </fieldset>
        {removed.length > 0 && (
          <p role="status">已选中 {removed.length} 项连接设置，保存供应商时确认删除。</p>
        )}
        <button className="portal-console-button is-primary" type="submit">
          保存供应商
        </button>
      </fieldset>
    </form>
  );
  return (
    <div className="model-console-supplier-settings">
      {keysForRotation.length > 0 && (
        <section className="model-console-keys" aria-labelledby="model-console-keys-title">
          <h3 id="model-console-keys-title">API Key</h3>
          {keysForRotation.map((credential) => (
            <CredentialKey
              key={credential.id}
              credential={credential}
              busy={busy}
              onRotate={onRotate}
            />
          ))}
        </section>
      )}
      {settings}
    </div>
  );
}
