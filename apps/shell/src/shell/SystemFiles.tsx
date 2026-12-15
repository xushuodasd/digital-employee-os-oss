import { Button } from '@deos/ui';
import {
  ArrowUp,
  ChevronRight,
  CircleAlert,
  Download,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  api,
  ApiError,
  type ApiWorkspace,
  type ApiWorkspaceFile,
  type ApiWorkspaceFiles,
} from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { DesktopContextMenu, type DesktopMenuAction } from './DesktopContextMenu';
import WorkspaceDocumentPreview from './WorkspaceDocumentPreview';
import {
  previewKindOf,
  previewSizeLimit,
  saveBlobDownload,
  type PreviewKind,
} from './documentPreview';
import { systemWorkspaceOf, useDesktopStore } from './desktopStore';
import './system-files.css';

const MAX_LISTED_ENTRIES = 1000;
const MAX_UPLOAD_SIZE = 32 * 1024 * 1024;
const collator = new Intl.Collator('zh-CN', { numeric: true });

type Scope = { token: string; orgId: string };
type Listing = { path: string; revision: number } & (
  { data: ApiWorkspaceFiles } | { error: string }
);
type FileAction =
  | { kind: 'mkdir' }
  | { kind: 'rename' | 'delete'; item: ApiWorkspaceFile }
  | { kind: 'replace'; file: File };
type Preview = { name: string; kind: PreviewKind; blob: Blob };

function fileError(error: unknown, fallback: string) {
  if (!(error instanceof ApiError)) return fallback;
  if (error.status === 401 || error.status === 403) return '没有权限访问此工作区或文件。';
  if (error.status === 404) {
    return error.code === 'WORKSPACE_NOT_FOUND'
      ? '工作区不可访问。'
      : '此文件或目录已不存在，或尚未生成。';
  }
  if (error.status === 409) return '同名文件或文件夹已存在。';
  if (error.status === 503) return '工作区文件服务暂不可用，请稍后重试。';
  if (error.status === 507) return '文件超出上传限制或工作区存储配额。';
  return error.status === 0 ? '无法连接文件服务，请重试。' : fallback;
}

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function parentPath(path: string) {
  return path.split('/').slice(0, -1).join('/');
}

function joinPath(parent: string, name: string) {
  return parent ? `${parent}/${name}` : name;
}

function validName(name: string) {
  return Boolean(
    name &&
    name.trim() === name &&
    name !== '.' &&
    name !== '..' &&
    !/[\\/:]/.test(name) &&
    !name.includes('\0'),
  );
}

function canPreview(item: ApiWorkspaceFile): PreviewKind | null {
  return item.isDir ? null : previewKindOf(item.name, item.size);
}

export default function SystemFiles() {
  const token = useSessionStore((state) => (state.status === 'signedIn' ? state.token : null));
  const user = useSessionStore((state) => state.user);
  const workspaceId = useDesktopStore((state) => state.workspaceId);
  if (!token || !user) return null;
  const kind = systemWorkspaceOf(workspaceId);
  return (
    <section className="system-files" aria-label="工作区文件">
      <WorkspaceFiles
        key={JSON.stringify([user.orgId, user.id, kind])}
        token={token}
        orgId={user.orgId}
        kind={kind}
      />
    </section>
  );
}

type FileStateProps = {
  state: 'loading' | 'empty' | 'error';
  message: string;
  onRetry?: () => void;
};

function FileState({ state, message, onRetry }: FileStateProps) {
  const Icon = state === 'loading' ? LoaderCircle : state === 'empty' ? Folder : CircleAlert;
  return (
    <div className="system-files-status" data-state={state}>
      <Icon size={27} strokeWidth={1.45} aria-hidden="true" />
      <p role={state === 'error' ? 'alert' : 'status'}>{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          重试
        </button>
      )}
    </div>
  );
}

function WorkspaceFiles({ token, orgId, kind }: Scope & { kind: 'personal' | 'team' }) {
  const [revision, setRevision] = useState(0);
  const [workspaceId, setWorkspaceId] = useState('');
  const [load, setLoad] = useState<
    { revision: number } & ({ workspaces: ApiWorkspace[] } | { error: string })
  >();

  useEffect(() => {
    const controller = new AbortController();
    const request =
      kind === 'personal'
        ? api.ensureWorkspace(token, orgId, controller.signal).then((workspace) => [workspace])
        : api
            .listWorkspaces(token, orgId, controller.signal)
            .then(({ items }) => items.filter((workspace) => workspace.kind === 'team'));
    void request.then(
      (workspaces) => {
        if (!controller.signal.aborted) setLoad({ revision, workspaces });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setLoad({ revision, error: fileError(error, '无法读取工作区。') });
      },
    );
    return () => controller.abort();
  }, [kind, orgId, token, revision]);

  if (load?.revision !== revision) {
    return <FileState state="loading" message="正在读取工作区…" />;
  }
  if ('error' in load) {
    return (
      <FileState
        state="error"
        message={load.error}
        onRetry={() => setRevision((value) => value + 1)}
      />
    );
  }

  const workspace = load.workspaces.find(({ id }) => id === workspaceId) ?? load.workspaces[0];
  if (!workspace) {
    return <FileState state="empty" message="当前账号没有可访问的团队工作区。" />;
  }
  return (
    <>
      {load.workspaces.length > 1 && (
        <label className="system-files-workspace">
          团队工作区
          <select value={workspace.id} onChange={(event) => setWorkspaceId(event.target.value)}>
            {load.workspaces.map(({ id }) => (
              <option key={id} value={id}>
                工作区 {id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
      )}
      <FileBrowser key={workspace.id} token={token} orgId={orgId} workspaceId={workspace.id} />
    </>
  );
}

function FileBrowser({ token, orgId, workspaceId }: Scope & { workspaceId: string }) {
  const target = useDesktopStore((state) => state.workspaceFileTarget);
  const [path, setPath] = useState('');
  const [revision, setRevision] = useState(0);
  const [listing, setListing] = useState<Listing>();
  const [selectedPath, setSelectedPath] = useState('');
  const [artifact, setArtifact] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<FileAction | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [menu, setMenu] = useState<{
    file: ApiWorkspaceFile;
    anchor: HTMLButtonElement;
    x: number;
    y: number;
  } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const breadcrumbTrail = useRef<HTMLDivElement>(null);
  const artifactRow = useRef<HTMLButtonElement>(null);
  const focusedArtifact = useRef('');
  const pendingAction = useRef<AbortController | null>(null);
  const previewRequest = useRef(0);

  useEffect(() => {
    if (!target) return;
    pendingAction.current?.abort();
    pendingAction.current = null;
    focusedArtifact.current = '';
    previewRequest.current += 1;
    setBusy(false);
    setAction(null);
    setMenu(null);
    setPath(parentPath(target.path));
    setSelectedPath(target.path);
    setArtifact(target.path);
    setPreview(null);
    setActionError('');
    setRevision((value) => value + 1);
    useDesktopStore.setState({ workspaceFileTarget: null });
  }, [target]);

  useEffect(() => {
    const controller = new AbortController();
    void api.listWorkspaceFiles(token, orgId, workspaceId, path, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setListing({ path, revision, data });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setListing({ path, revision, error: fileError(error, '无法读取目录。') });
      },
    );
    return () => controller.abort();
  }, [orgId, path, revision, token, workspaceId]);

  useEffect(() => () => pendingAction.current?.abort(), []);
  useEffect(() => {
    const trail = breadcrumbTrail.current;
    if (trail) trail.scrollLeft = trail.scrollWidth;
  }, [path]);
  useEffect(() => {
    if (!menu) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Element && event.target.closest('.system-context-menu')) return;
      setMenu(null);
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [menu]);

  const currentListing =
    listing?.path === path && listing.revision === revision ? listing : undefined;
  const data = currentListing && 'data' in currentListing ? currentListing.data : undefined;
  const entries = [...(data?.items ?? [])].sort(
    (left, right) =>
      Number(right.isDir) - Number(left.isDir) || collator.compare(left.name, right.name),
  );
  const selected = entries.find((entry) => entry.path === selectedPath);
  const segments = path ? path.split('/') : [];
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    if (artifact && selected?.path === artifact && focusedArtifact.current !== artifact) {
      artifactRow.current?.focus({ preventScroll: true });
      focusedArtifact.current = artifact;
    }
  }, [artifact, selected?.path]);

  function navigate(next: string) {
    previewRequest.current += 1;
    setPath(next);
    setArtifact('');
    setSelectedPath('');
    setActionError('');
    setPreview(null);
    setMenu(null);
  }

  async function run(operation: (signal: AbortSignal) => Promise<void>, fallback: string) {
    if (pendingAction.current) return;
    const controller = new AbortController();
    pendingAction.current = controller;
    setActionError('');
    setBusy(true);
    try {
      await operation(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setActionError(fileError(error, fallback));
    } finally {
      if (pendingAction.current === controller) pendingAction.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function download(item: ApiWorkspaceFile) {
    return run(async (signal) => {
      const blob = await api.downloadWorkspaceFile(token, orgId, workspaceId, item.path, signal);
      if (!signal.aborted) saveBlobDownload(blob, item.name);
    }, '无法下载文件，请重试。');
  }

  function open(item: ApiWorkspaceFile) {
    if (item.isDir) {
      navigate(item.path);
      return;
    }

    const requestId = previewRequest.current + 1;
    previewRequest.current = requestId;
    setSelectedPath(item.path);
    const kind = canPreview(item);
    if (!kind) {
      void download(item);
      return;
    }

    setPreview(null);
    void run(async (signal) => {
      const blob = await api.downloadWorkspaceFile(token, orgId, workspaceId, item.path, signal);
      if (signal.aborted || requestId !== previewRequest.current) return;
      if (blob.size > previewSizeLimit(kind)) {
        setActionError('文件过大，请下载查看。');
        return;
      }
      setPreview({ name: item.name, kind, blob });
    }, '无法预览文件，请重试。');
  }

  function closePreview() {
    previewRequest.current += 1;
    setPreview(null);
  }

  function completeMutation(signal: AbortSignal, nextSelection = '') {
    if (signal.aborted) return;
    previewRequest.current += 1;
    setAction(null);
    setArtifact('');
    setPreview(null);
    setSelectedPath(nextSelection);
    refresh();
  }

  function upload(file: File, mode: 'create' | 'replace' = 'create') {
    const destination = joinPath(path, file.name);
    return run(async (signal) => {
      try {
        await api.uploadWorkspaceFile(token, orgId, workspaceId, destination, file, signal, mode);
      } catch (error) {
        if (
          mode === 'create' &&
          !signal.aborted &&
          error instanceof ApiError &&
          error.status === 412 &&
          error.code === 'FILE_EXISTS'
        ) {
          setAction({ kind: 'replace', file });
          return;
        }
        throw error;
      }
      completeMutation(signal, destination);
    }, '无法上传文件，请重试。');
  }

  function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !data || busy) return;
    setActionError('');
    if (file.size > MAX_UPLOAD_SIZE) {
      setActionError('单个文件不能超过 32 MiB。');
    } else if (!validName(file.name)) {
      setActionError('此文件名无法上传，请修改文件名后重试。');
    } else {
      const existing = entries.find((item) => item.name === file.name);
      if (existing?.isDir) setActionError('同名文件夹已存在。');
      else if (existing) setAction({ kind: 'replace', file });
      else void upload(file);
    }
  }

  function submitAction(name: string) {
    if (!action) return;
    if (action.kind === 'replace') {
      void upload(action.file, 'replace');
      return;
    }
    if (action.kind !== 'delete' && !validName(name)) {
      setActionError('请输入有效的名称，名称不能包含斜杠或冒号。');
      return;
    }
    void run(async (signal) => {
      const destination = joinPath(path, name);
      if (action.kind === 'mkdir') {
        await api.createWorkspaceFolder(token, orgId, workspaceId, destination, signal);
        completeMutation(signal, destination);
      } else if (action.kind === 'rename') {
        if (action.item.path !== destination) {
          await api.renameWorkspaceFile(
            token,
            orgId,
            workspaceId,
            action.item.path,
            destination,
            signal,
          );
        }
        completeMutation(signal, destination);
      } else {
        await api.deleteWorkspaceFile(token, orgId, workspaceId, action.item.path, signal);
        completeMutation(signal);
      }
    }, '文件操作未完成，请重试。');
  }

  function showMenu(
    event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>,
    file: ApiWorkspaceFile,
  ) {
    if (busy) return;
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.currentTarget;
    const rect = anchor.getBoundingClientRect();
    setSelectedPath(file.path);
    setMenu({
      file,
      anchor,
      x: 'clientX' in event ? event.clientX : rect.left,
      y: 'clientY' in event ? event.clientY : rect.bottom,
    });
  }

  function itemActions(file: ApiWorkspaceFile): DesktopMenuAction[] {
    const kind = canPreview(file);
    return [
      {
        label: file.isDir ? '打开' : kind ? '预览' : '下载',
        icon: file.isDir ? Folder : FileText,
        run: () => open(file),
      },
      ...(kind ? [{ label: '下载', icon: Download, run: () => void download(file) }] : []),
      {
        label: '重命名',
        icon: Pencil,
        run: () => {
          setActionError('');
          setAction({ kind: 'rename', item: file });
        },
      },
      {
        label: '删除',
        icon: Trash2,
        run: () => {
          setActionError('');
          setAction({ kind: 'delete', item: file });
        },
      },
    ];
  }

  const menuHost = menu?.anchor.closest<HTMLElement>('.system-workspace, .desktop');
  function dismissMenu() {
    menu?.anchor.focus({ preventScroll: true });
    setMenu(null);
  }

  return (
    <>
      <header className="system-files-chrome">
        <div className="system-files-location">
          <nav className="system-files-breadcrumb" aria-label="目录路径">
            <button
              type="button"
              className="system-files-icon-button"
              aria-label="上一级"
              title="上一级"
              disabled={!path || busy}
              onClick={() => navigate(parentPath(path))}
            >
              <ArrowUp size={16} aria-hidden="true" />
            </button>
            <div className="system-files-trail" ref={breadcrumbTrail}>
              <button
                type="button"
                aria-current={!path ? 'page' : undefined}
                disabled={!path || busy}
                onClick={() => navigate('')}
              >
                <HardDrive size={15} aria-hidden="true" />
                工作区
              </button>
              {segments.map((segment, index) => {
                const crumbPath = segments.slice(0, index + 1).join('/');
                return (
                  <span key={crumbPath}>
                    <ChevronRight size={12} aria-hidden="true" />
                    <button
                      type="button"
                      aria-current={crumbPath === path ? 'page' : undefined}
                      title={segment}
                      disabled={crumbPath === path || busy}
                      onClick={() => navigate(crumbPath)}
                    >
                      {segment}
                    </button>
                  </span>
                );
              })}
            </div>
          </nav>
          <button
            type="button"
            className="system-files-icon-button"
            aria-label="刷新"
            title="刷新"
            disabled={busy}
            onClick={() => {
              setActionError('');
              refresh();
            }}
          >
            <RefreshCw size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="system-files-toolbar" role="group" aria-label="文件操作">
          <button
            type="button"
            className="system-files-create"
            disabled={busy || !data}
            onClick={() => {
              setActionError('');
              setAction({ kind: 'mkdir' });
            }}
          >
            <FolderPlus size={16} aria-hidden="true" />
            新建文件夹
          </button>
          <button type="button" disabled={busy || !data} onClick={() => fileInput.current?.click()}>
            <Upload size={16} aria-hidden="true" />
            上传
          </button>
          <input
            type="file"
            hidden
            aria-label="选择上传文件"
            ref={fileInput}
            onChange={handleFileInput}
          />
          {selected && (
            <div className="system-files-selection-tools" role="group" aria-label="所选项目">
              {itemActions(selected).map(({ label, icon: Icon, run: perform }) => (
                <button
                  key={label}
                  type="button"
                  aria-label={label}
                  title={label}
                  disabled={busy}
                  onClick={perform}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </header>
      {!action && actionError && (
        <p className="system-files-message" role="alert">
          {actionError}
        </p>
      )}
      {artifact && data && !entries.some((entry) => entry.path === artifact) && (
        <p className="system-files-message" role="status">
          任务产物还未生成或已移除，可刷新重试。
        </p>
      )}
      <div className="system-files-content" data-preview={Boolean(preview)}>
        <div className="system-files-list">
          {!currentListing ? (
            <FileState state="loading" message="正在读取目录…" />
          ) : 'error' in currentListing ? (
            <FileState state="error" message={currentListing.error} onRetry={refresh} />
          ) : entries.length === 0 ? (
            <FileState state="empty" message="此文件夹为空。" />
          ) : (
            <table aria-label="文件列表">
              <thead>
                <tr>
                  <th scope="col">名称</th>
                  <th scope="col">大小</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((file) => {
                  const Icon = file.isDir ? Folder : FileText;
                  return (
                    <tr key={file.path} data-selected={selectedPath === file.path}>
                      <td>
                        <button
                          type="button"
                          ref={file.path === artifact ? artifactRow : undefined}
                          aria-pressed={selectedPath === file.path}
                          className="system-files-entry"
                          onClick={() => setSelectedPath(file.path)}
                          onDoubleClick={() => {
                            if (!busy) open(file);
                          }}
                          onContextMenu={(event) => showMenu(event, file)}
                          onKeyDown={(event) => {
                            if (
                              event.key === 'ContextMenu' ||
                              (event.shiftKey && event.key === 'F10')
                            )
                              showMenu(event, file);
                            if (event.key === 'Enter' && !busy) {
                              event.preventDefault();
                              open(file);
                            }
                          }}
                        >
                          <span className="system-files-type-icon" data-folder={file.isDir}>
                            <Icon size={18} aria-hidden="true" />
                          </span>
                          <span className="system-files-name">{file.name}</span>
                        </button>
                      </td>
                      <td>{file.isDir ? null : fileSize(file.size)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        {preview && (
          <section className="system-files-preview" aria-label={`预览 ${preview.name}`}>
            <header>
              <FileText size={16} aria-hidden="true" />
              <strong title={preview.name}>{preview.name}</strong>
              <button
                type="button"
                className="system-files-icon-button"
                aria-label="关闭预览"
                title="关闭预览"
                onClick={closePreview}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>
            <WorkspaceDocumentPreview
              key={`${preview.name}:${preview.kind}:${preview.blob.size}`}
              name={preview.name}
              kind={preview.kind}
              blob={preview.blob}
            />
          </section>
        )}
      </div>
      {data && (
        <footer className="system-files-footer">
          <span>
            {entries.length} 个项目
            {entries.length >= MAX_LISTED_ENTRIES && ' · 目录最多显示 1,000 项'}
          </span>
          {typeof data.usage?.bytes === 'number' &&
            typeof data.usage?.byteLimit === 'number' &&
            data.usage.byteLimit > 0 && (
              <span>
                工作区用量 {fileSize(data.usage.bytes)} / {fileSize(data.usage.byteLimit)}
              </span>
            )}
        </footer>
      )}
      {menu &&
        menuHost &&
        createPortal(
          <DesktopContextMenu
            label={`${menu.file.name}菜单`}
            x={menu.x}
            y={menu.y}
            actions={itemActions(menu.file)}
            onDismiss={dismissMenu}
            onSelect={({ run: perform }) => {
              dismissMenu();
              perform();
            }}
          />,
          menuHost,
        )}
      {action && (
        <FileActionDialog
          action={action}
          busy={busy}
          error={actionError}
          onCancel={() => {
            setAction(null);
            setActionError('');
          }}
          onSubmit={submitAction}
        />
      )}
    </>
  );
}

function FileActionDialog({
  action,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  action: FileAction;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(action.kind === 'rename' ? action.item.name : '');

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const labels = { mkdir: '新建文件夹', rename: '重命名', delete: '删除', replace: '覆盖文件' };
  const label = labels[action.kind];

  return (
    <dialog
      ref={dialog}
      className="system-files-dialog"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onSubmit(name);
        }}
      >
        <h2>{label}</h2>
        {(action.kind === 'mkdir' || action.kind === 'rename') && (
          <label>
            名称
            <input required value={name} onChange={(event) => setName(event.target.value)} />
          </label>
        )}
        {action.kind === 'delete' && (
          <p>
            永久删除「{action.item.name}」{action.item.isDir ? '及其中的全部内容' : ''}？
          </p>
        )}
        {action.kind === 'replace' && <p>用上传的文件覆盖「{action.file.name}」？</p>}
        {error && <p role="alert">{error}</p>}
        <footer>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? '正在处理…' : label}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
