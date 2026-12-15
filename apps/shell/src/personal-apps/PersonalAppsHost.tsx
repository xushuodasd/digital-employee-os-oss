import { Button } from '@deos/ui';
import { ChevronLeft, Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  api,
  type ApiPersonalApp,
  type ApiPersonalAppRelease,
  type ApiPersonalAppVersion,
} from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { useDesktopStore, type PersonalAppLaunch } from '../shell/desktopStore';
import { onPersonalAppDeleted, refreshReleasedPersonalApps } from '../shell/releasedPersonalApps';
import { PersonalRecordsApp } from './PersonalRecordsApp';
import { validatePersonalRecordsDefinition, type PersonalRecordsDefinition } from './definition';
import {
  isPersonalRecordVersionConflict,
  type PersonalRecord,
  type PersonalRecordsCapability,
} from './records';
import './personal-apps-host.css';

type AppScope = { token: string; orgId: string };
type LoadState<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error' };
type PreviewAction = { label: string; disabled: boolean; current: boolean; onClick(): void };
type PersonalProgramDefinition = {
  kind: 'linux-web-program';
  title: string;
  summary: string;
};

function readVersionDefinition(
  raw: unknown,
): PersonalRecordsDefinition | PersonalProgramDefinition {
  if (raw && typeof raw === 'object' && 'kind' in raw && raw.kind === 'linux-web-program') {
    if (
      !('version' in raw) ||
      raw.version !== 1 ||
      !('title' in raw) ||
      typeof raw.title !== 'string' ||
      !raw.title.trim() ||
      !('summary' in raw) ||
      typeof raw.summary !== 'string' ||
      !raw.summary.trim() ||
      !('digest' in raw) ||
      typeof raw.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(raw.digest)
    ) {
      throw new Error('Invalid Linux program definition');
    }
    return { kind: raw.kind, title: raw.title, summary: raw.summary };
  }
  return validatePersonalRecordsDefinition(raw);
}

// 个人应用名多以「个人」开头，跳过后取首字更有辨识度。
function appMark(name: string): string {
  const trimmed = name.replace(/^(我的|个人)/, '').trim();
  return (trimmed || name).charAt(0);
}

export default function PersonalAppsHost() {
  const token = useSessionStore((state) => (state.status === 'signedIn' ? state.token : null));
  const userId = useSessionStore((state) => state.user?.id);
  const orgId = useSessionStore((state) => state.user?.orgId);

  if (!token || !userId || !orgId) return null;
  return <PersonalAppsCatalog key={`${orgId}:${userId}:${token}`} token={token} orgId={orgId} />;
}

function PersonalAppsCatalog({ token, orgId }: AppScope) {
  const [catalog, setCatalog] = useState<LoadState<ApiPersonalApp[]>>({ status: 'loading' });
  const [selected, setSelected] = useState<{
    app: Pick<ApiPersonalApp, 'id' | 'name'>;
    launch?: PersonalAppLaunch & { requestId: string };
  } | null>(null);
  const target = useDesktopStore((state) => state.personalAppLaunch);
  useEffect(() => {
    if (!target || target !== useDesktopStore.getState().personalAppLaunch) return;
    useDesktopStore.setState({ personalAppLaunch: null });
    setSelected({ app: { id: target.appId, name: target.title }, launch: target });
  }, [target]);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((value) => value + 1);
  useEffect(
    () =>
      onPersonalAppDeleted((id) => {
        setSelected((current) => (current?.app.id === id ? null : current));
        setRevision((value) => value + 1);
      }),
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    setCatalog({ status: 'loading' });
    void api.personalApps(token, orgId, controller.signal).then(
      ({ items }) => {
        if (!controller.signal.aborted) setCatalog({ status: 'ready', data: items ?? [] });
      },
      () => {
        if (!controller.signal.aborted) setCatalog({ status: 'error' });
      },
    );
    return () => controller.abort();
  }, [orgId, revision, token]);

  const openXunxing = () => useDesktopStore.getState().openXunxingBuilder();

  return (
    <section className="personal-apps-host" aria-label="我的应用">
      {selected ? (
        <PersonalAppWindow
          key={selected.launch?.requestId ?? selected.app.id}
          app={selected.app}
          launch={selected.launch}
          orgId={orgId}
          token={token}
          onBack={() => {
            if (selected.launch) reload();
            setSelected(null);
          }}
        />
      ) : (
        <>
          <header className="personal-apps-host__toolbar">
            <span className="personal-apps-host__count" role="status">
              {catalog.status === 'loading'
                ? '正在读取应用…'
                : catalog.status === 'ready'
                  ? `${catalog.data.length} 个应用`
                  : ''}
            </span>
            <div className="personal-apps-host__actions">
              <button
                type="button"
                className="personal-apps-host__icon-button"
                title="制作应用"
                aria-label="制作应用"
                onClick={openXunxing}
              >
                <Plus size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="personal-apps-host__icon-button"
                title="刷新"
                aria-label="刷新"
                onClick={reload}
                disabled={catalog.status === 'loading'}
              >
                <RefreshCw size={15} aria-hidden="true" />
              </button>
            </div>
          </header>
          <div className="personal-apps-host__catalog">
            {catalog.status === 'error' ? <p role="alert">读取应用失败，请刷新重试。</p> : null}
            {catalog.status === 'ready' ? (
              <div className="personal-apps-host__grid">
                {catalog.data.map((app) => (
                  <button
                    key={app.id}
                    type="button"
                    className="personal-apps-host__tile"
                    onClick={() => setSelected({ app })}
                  >
                    <span className="personal-apps-host__mark" aria-hidden="true">
                      {appMark(app.name)}
                    </span>
                    <span className="personal-apps-host__copy">
                      <strong>{app.name}</strong>
                      {app.description ? <small>{app.description}</small> : null}
                    </span>
                  </button>
                ))}
                <button
                  type="button"
                  className="personal-apps-host__tile personal-apps-host__tile--create"
                  onClick={openXunxing}
                >
                  <span className="personal-apps-host__mark" aria-hidden="true">
                    <Plus size={18} />
                  </span>
                  <span className="personal-apps-host__copy">
                    <strong>制作新应用</strong>
                    <small>在七曜巡星中描述想要的应用。</small>
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

type VersionSet = { items: ApiPersonalAppVersion[]; release: ApiPersonalAppRelease | null };

function PersonalAppWindow({
  app,
  orgId,
  token,
  onBack,
  launch,
}: AppScope & {
  app: Pick<ApiPersonalApp, 'id' | 'name'>;
  onBack(): void;
  launch?: PersonalAppLaunch;
}) {
  const pendingLaunch = useRef(Boolean(launch));
  const consumeLaunch = useCallback(() => {
    if (!pendingLaunch.current) return false;
    pendingLaunch.current = false;
    const { windows, activeId } = useDesktopStore.getState();
    return (
      !document.hidden &&
      windows.some(
        (win) => win.id === activeId && win.appId === 'system-personal-apps' && !win.minimized,
      )
    );
  }, []);
  const [versions, setVersions] = useState<LoadState<VersionSet>>({ status: 'loading' });
  const [revision, setRevision] = useState(0);
  const [viewVersions, setViewVersions] = useState(false);
  const [chosenVersionId, setChosenVersionId] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [publicationError, setPublicationError] = useState('');
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    setVersions({ status: 'loading' });
    void Promise.all([
      api.personalAppVersions(token, orgId, app.id, controller.signal),
      api.personalAppRelease(token, orgId, app.id, controller.signal).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }),
    ]).then(
      ([{ items }, release]) => {
        if (!controller.signal.aborted) {
          setVersions({
            status: 'ready',
            data: {
              items: [...(items ?? [])].sort((a, b) => b.versionNumber - a.versionNumber),
              release,
            },
          });
        }
      },
      () => {
        if (!controller.signal.aborted) setVersions({ status: 'error' });
      },
    );
    return () => controller.abort();
  }, [app.id, orgId, revision, token]);

  const loaded = versions.status === 'ready' ? versions.data : null;
  const previewing = viewVersions || !loaded?.release;
  const versionId = previewing
    ? (loaded?.items.find((item) => item.id === chosenVersionId)?.id ?? loaded?.items[0]?.id)
    : loaded.release?.versionId;

  async function publish() {
    if (!loaded || !versionId || publishing) return;
    if (loaded.release?.versionId === versionId) {
      setViewVersions(false);
      return;
    }

    setPublishing(true);
    setPublicationError('');
    try {
      const release = await api.publishPersonalApp(
        token,
        orgId,
        app.id,
        versionId,
        loaded.release?.versionId ?? '',
      );
      setVersions({ status: 'ready', data: { items: loaded.items, release } });
      refreshReleasedPersonalApps();
      setViewVersions(false);
    } catch (error) {
      if (isPersonalRecordVersionConflict(error)) {
        setPublicationError('应用版本已在别处更新，请核对当前版本后再操作。');
        refresh();
      } else {
        setPublicationError('未能添加这个版本，请重试。');
      }
    } finally {
      setPublishing(false);
    }
  }

  return (
    <>
      <header className="personal-apps-host__toolbar">
        <Button type="button" variant="ghost" onClick={onBack} disabled={publishing}>
          <ChevronLeft size={16} aria-hidden="true" /> 返回我的应用
        </Button>
        {launch ? null : loaded?.release && !previewing ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setPublicationError('');
              setViewVersions(true);
            }}
          >
            查看版本
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            onClick={refresh}
            disabled={publishing || versions.status === 'loading'}
          >
            <RefreshCw size={14} aria-hidden="true" /> 刷新版本
          </Button>
        )}
      </header>
      {launch ? (
        versions.status === 'error' ? (
          <div role="alert">
            无法读取应用版本。<Button onClick={refresh}>重试</Button>
          </div>
        ) : !loaded ? (
          <p role="status">正在核对应用版本…</p>
        ) : !loaded.items.some(
            (item) => item.id === launch.versionId && item.versionNumber === launch.versionNumber,
          ) ||
          (!launch.preview && loaded.release?.versionId !== launch.versionId) ? (
          <p role="alert">
            此回执对应的版本已不可用或正式版已变更，请返回「我的应用」查看当前版本。
          </p>
        ) : (
          <PersonalAppVersion
            appId={app.id}
            versionId={launch.versionId}
            token={token}
            orgId={orgId}
            previewOnly={launch.preview}
            consumeLaunch={consumeLaunch}
          />
        )
      ) : previewing || !versionId ? (
        <div className="personal-apps-host__content">
          <h2>{app.name}</h2>
          {publicationError ? <p role="alert">{publicationError}</p> : null}
          {versions.status === 'loading' ? <p role="status">正在读取版本…</p> : null}
          {versions.status === 'error' ? <p role="alert">读取版本失败，请刷新重试。</p> : null}
          {loaded && !versionId ? <p>还没有可以预览的版本。应用制作完成后，请刷新查看。</p> : null}
          {loaded && versionId ? (
            <>
              <label className="personal-apps-host__version-picker">
                应用版本
                <select
                  value={versionId}
                  disabled={publishing}
                  onChange={(event) => {
                    setPublicationError('');
                    setChosenVersionId(event.target.value);
                  }}
                >
                  {loaded.items.map((item) => (
                    <option key={item.id} value={item.id}>
                      版本 {item.versionNumber}
                      {item.id === loaded.release?.versionId ? '（当前使用）' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <PersonalAppVersion
                key={versionId}
                appId={app.id}
                versionId={versionId}
                orgId={orgId}
                token={token}
                previewAction={{
                  label:
                    loaded.release?.versionId === versionId
                      ? '打开应用'
                      : loaded.release
                        ? '使用此版本'
                        : '添加到我的应用',
                  disabled: publishing,
                  current: loaded.release?.versionId === versionId,
                  onClick: () => void publish(),
                }}
              />
            </>
          ) : null}
        </div>
      ) : (
        <PersonalAppVersion
          key={versionId}
          appId={app.id}
          versionId={versionId}
          orgId={orgId}
          token={token}
        />
      )}
    </>
  );
}

function personalRecords(token: string, orgId: string, appId: string): PersonalRecordsCapability {
  return {
    async list() {
      const limit = 200;
      const records: PersonalRecord[] = [];
      for (let offset = 0; offset < 1000; offset += limit) {
        const { items } = await api.personalAppRecords(token, orgId, appId, limit, offset);
        records.push(...(items ?? []));
        if (!items || items.length < limit) break;
      }
      return records;
    },
    create: (data) => api.createPersonalAppRecord(token, orgId, appId, data),
    update: (id, data, version) =>
      api.updatePersonalAppRecord(token, orgId, appId, id, data, version),
    remove: (id, version) => api.deletePersonalAppRecord(token, orgId, appId, id, version),
  };
}

function PersonalAppVersion({
  appId,
  versionId,
  orgId,
  token,
  previewAction,
  previewOnly = false,
  consumeLaunch,
}: AppScope & {
  appId: string;
  versionId: string;
  previewAction?: PreviewAction;
  previewOnly?: boolean;
  consumeLaunch?: () => boolean;
}) {
  const [version, setVersion] = useState<
    LoadState<PersonalRecordsDefinition | PersonalProgramDefinition>
  >({
    status: 'loading',
  });
  const [revision, setRevision] = useState(0);
  const records = useMemo(() => personalRecords(token, orgId, appId), [appId, orgId, token]);

  useEffect(() => {
    const controller = new AbortController();
    setVersion({ status: 'loading' });
    void api
      .personalAppVersion(token, orgId, appId, versionId, controller.signal)
      .then(({ definition }) => {
        if (!controller.signal.aborted) {
          setVersion({ status: 'ready', data: readVersionDefinition(definition) });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setVersion({ status: 'error' });
      });
    return () => controller.abort();
  }, [appId, orgId, revision, token, versionId]);

  if (version.status === 'loading') {
    return (
      <p className="personal-apps-host__feedback" role="status">
        正在打开应用…
      </p>
    );
  }
  if (version.status === 'error') {
    return (
      <div className="personal-apps-host__feedback">
        <p role="alert">无法打开这个版本，请重试。</p>
        <Button type="button" variant="ghost" onClick={() => setRevision((value) => value + 1)}>
          重试
        </Button>
      </div>
    );
  }

  if (version.data.kind === 'linux-web-program') {
    return (
      <PersonalProgramVersion
        appId={appId}
        versionId={versionId}
        definition={version.data}
        previewAction={previewAction?.current ? undefined : previewAction}
        preview={previewOnly || Boolean(previewAction && !previewAction.current)}
        consumeLaunch={consumeLaunch}
      />
    );
  }
  if (!previewAction && !previewOnly)
    return <PersonalRecordsApp definition={version.data} records={records} />;
  const { title, summary, fields } = version.data;
  return (
    <section className="personal-apps-host__preview" aria-label="应用预览">
      <h3>{title}</h3>
      <p>{summary}</p>
      <ul aria-label="记录字段">
        {fields.map((field) => (
          <li key={field.key}>
            {field.label}
            {field.required ? '（必填）' : ''}
          </li>
        ))}
      </ul>
      {previewAction && (
        <Button type="button" onClick={previewAction.onClick} disabled={previewAction.disabled}>
          {previewAction.label}
        </Button>
      )}
    </section>
  );
}

function PersonalProgramVersion({
  appId,
  versionId,
  definition,
  previewAction,
  preview,
  consumeLaunch,
}: {
  appId: string;
  versionId: string;
  definition: PersonalProgramDefinition;
  previewAction?: PreviewAction;
  preview: boolean;
  consumeLaunch?: () => boolean;
}) {
  const openProgram = useCallback(() => {
    useDesktopStore.getState().openApp('personal-program', {
      appId,
      versionId,
      name: definition.title,
      preview,
    });
  }, [appId, versionId, definition.title, preview]);
  useEffect(() => {
    if (consumeLaunch?.()) openProgram();
  }, [consumeLaunch, openProgram]);

  return (
    <section
      className={preview ? 'personal-apps-host__preview' : 'personal-apps-host__content'}
      aria-label={preview ? '应用预览' : 'Linux 程序'}
    >
      <h3>{definition.title}</h3>
      <p>{definition.summary}</p>
      <div className="personal-apps-host__program-actions">
        <Button
          type="button"
          variant="ghost"
          disabled={previewAction?.disabled}
          onClick={openProgram}
        >
          {preview ? '在窗口预览' : '在窗口打开'}
        </Button>
        {previewAction ? (
          <Button
            type="button"
            variant="ghost"
            onClick={previewAction.onClick}
            disabled={previewAction.disabled}
          >
            {previewAction.label}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
