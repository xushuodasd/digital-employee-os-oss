import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDownToLine } from 'lucide-react';
import { api, ApiError, type ApiQiyaoRelease } from '../api/client';
import { useSessionStore, type SessionStatus } from '../session/sessionStore';
import { followPortalLink, loginPath } from './routes';

type CatalogState =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; releases: ApiQiyaoRelease[] };

type DownloadState = { id: string; status: 'pending' | 'error' } | null;

const examples = [
  {
    slug: 'meeting-actions',
    name: '会议行动项',
    description: '用固定格式记录会议决定、负责人和截止日期。',
    version: '0.1.0',
  },
  {
    slug: 'weekly-outline',
    name: '周报提纲',
    description: '按本周进展、风险和下周计划搭一份周报草稿。',
    version: '0.1.0',
  },
  {
    slug: 'customer-follow-up',
    name: '客户跟进纪要',
    description: '按客户反馈、已确认事项和下次跟进时间整理沟通材料。',
    version: '0.1.0',
  },
];

function ReleaseRow({
  name,
  description,
  version,
  children,
}: Pick<ApiQiyaoRelease, 'name' | 'description' | 'version'> & { children: ReactNode }) {
  return (
    <li>
      <div className="public-dlc-description">
        <h3 title={name}>{name}</h3>
        {description && <p title={description}>{description}</p>}
      </div>
      <div className="public-dlc-metadata">
        <span className="public-dlc-version" title={version}>
          {version}
        </span>
        <div className="public-dlc-action">{children}</div>
      </div>
    </li>
  );
}

function isCurrentSession(token: string, orgId: string) {
  const session = useSessionStore.getState();
  return session.status === 'signedIn' && session.token === token && session.user?.orgId === orgId;
}

function signOutIfExpired(error: unknown) {
  if (error instanceof ApiError && error.status === 401) {
    useSessionStore.getState().signOut('登录已过期，请重新登录');
  }
}

function OrganizationCatalog({ token, orgId }: { token: string; orgId: string }) {
  const [catalog, setCatalog] = useState<CatalogState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [download, setDownload] = useState<DownloadState>(null);
  const downloadRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .qiyaoReleases(token, orgId, controller.signal)
      .then(({ items }) => {
        if (controller.signal.aborted || !isCurrentSession(token, orgId)) return;
        const releases = items.filter(
          ({ id, version, kind }) =>
            kind === 'dlc' &&
            !examples.some(
              (example) => id === `qiyao-demo.${example.slug}` && version === example.version,
            ),
        );
        setCatalog({ status: 'ready', releases });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || !isCurrentSession(token, orgId)) return;
        signOutIfExpired(error);
        setCatalog({ status: 'error' });
      });
    return () => controller.abort();
  }, [token, orgId, attempt]);

  useEffect(() => () => downloadRequest.current?.abort(), []);

  async function downloadRelease(release: ApiQiyaoRelease) {
    if (downloadRequest.current) return;
    const controller = new AbortController();
    downloadRequest.current = controller;
    setDownload({ id: release.id, status: 'pending' });

    try {
      const blob = await api.downloadQiyaoRelease(token, orgId, release, controller.signal);
      if (controller.signal.aborted || !isCurrentSession(token, orgId)) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${release.id}-${release.version}.qydlc`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setDownload(null);
    } catch (error) {
      if (controller.signal.aborted || !isCurrentSession(token, orgId)) return;
      signOutIfExpired(error);
      setDownload({ id: release.id, status: 'error' });
    } finally {
      downloadRequest.current = null;
    }
  }

  if (catalog.status === 'loading') {
    return (
      <p className="public-status" role="status">
        正在加载 DLC…
      </p>
    );
  }

  if (catalog.status === 'error') {
    return (
      <div className="public-status public-status-error">
        <p role="alert">暂时无法获取 DLC。</p>
        <button
          type="button"
          className="public-button"
          onClick={() => {
            setCatalog({ status: 'loading' });
            setAttempt((previous) => previous + 1);
          }}
        >
          重试
        </button>
      </div>
    );
  }

  if (catalog.releases.length === 0) {
    return <p className="public-status">当前组织暂无其他 DLC。</p>;
  }

  return (
    <>
      <ul className="public-dlc-list">
        {catalog.releases.map((release) => (
          <ReleaseRow key={release.id} {...release}>
            <button
              type="button"
              className="public-button public-dlc-download"
              disabled={download?.status === 'pending'}
              onClick={() => void downloadRelease(release)}
              aria-label={`下载 ${release.name}`}
            >
              <ArrowDownToLine size={15} aria-hidden="true" />
              {download?.id === release.id && download.status === 'pending' ? '下载中…' : '下载'}
            </button>
          </ReleaseRow>
        ))}
      </ul>
      {download?.status === 'error' && (
        <p className="public-dlc-error" role="alert">
          下载失败，请重试。
        </p>
      )}
    </>
  );
}

export default function DlcCatalog({ sessionStatus }: { sessionStatus: SessionStatus }) {
  const token = useSessionStore((state) => state.token);
  const user = useSessionStore((state) => state.user);

  return (
    <div className="public-dlc-catalog">
      <section className="public-dlc-section" aria-labelledby="public-dlc-examples-title">
        <h2 id="public-dlc-examples-title">示例 DLC</h2>
        <ul className="public-dlc-list">
          {examples.map(({ slug, ...example }) => {
            const file = `${slug}.qydlc`;
            return (
              <ReleaseRow key={slug} {...example}>
                <a
                  className="public-button public-dlc-download"
                  href={`${import.meta.env.BASE_URL}dlc-examples/${file}`}
                  download={file}
                  aria-label={`下载 ${example.name}`}
                >
                  <ArrowDownToLine size={15} aria-hidden="true" /> 下载
                </a>
              </ReleaseRow>
            );
          })}
        </ul>
      </section>
      <section className="public-dlc-section" aria-labelledby="public-dlc-catalog-title">
        <h2 id="public-dlc-catalog-title">组织发行版</h2>
        {sessionStatus === 'checking' && (
          <p className="public-status" role="status">
            正在恢复会话…
          </p>
        )}
        {sessionStatus === 'signedOut' && (
          <div className="public-status public-dlc-sign-in">
            <p>登录后查看组织发行版。</p>
            <a
              className="public-button public-dlc-download"
              href={loginPath('/dlc')}
              onClick={followPortalLink}
            >
              登录查看 DLC
            </a>
          </div>
        )}
        {sessionStatus === 'signedIn' && token && user && (
          <OrganizationCatalog
            key={JSON.stringify([user.orgId, user.id, token])}
            orgId={user.orgId}
            token={token}
          />
        )}
      </section>
    </div>
  );
}
