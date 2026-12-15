import { ChevronLeft, CircleAlert, Folder, LoaderCircle, Plus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api, type ApiWorkspaceFile } from '../api/client';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function focusableWithin(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !element.hasAttribute('hidden') && element.getAttribute('aria-hidden') !== 'true',
  );
}

function normalizePath(path: string): string {
  return path
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join('/');
}

function parentPath(path: string): string {
  return path.split('/').slice(0, -1).join('/');
}

function joinPath(base: string, name: string): string {
  return base ? `${base}/${name}` : name;
}

export default function XunxingDirectoryPicker({
  token,
  orgId,
  workspaceId,
  initialPath,
  onSelect,
  onClose,
  error,
  busy = false,
}: {
  token: string;
  orgId: string;
  workspaceId: string;
  initialPath: string;
  onSelect: (path: string) => void;
  onClose: () => void;
  /** Inline failure from the caller, e.g. a rejected rebind. */
  error?: string;
  busy?: boolean;
}) {
  const [path, setPath] = useState(() => normalizePath(initialPath));
  const [files, setFiles] = useState<ApiWorkspaceFile[] | null>(null);
  const [listError, setListError] = useState('');
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [createError, setCreateError] = useState('');
  const [creatingBusy, setCreatingBusy] = useState(false);
  const titleId = useId();
  const listId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  // Escape must close the picker no matter where focus is (the backdrop click
  // leaves focus on the body), and Tab must stay inside the modal.
  useEffect(() => {
    function handleDocumentKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab') {
        return;
      }
      const dialog = dialogRef.current;
      if (!dialog) {
        return;
      }
      const focusable = focusableWithin(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0] as HTMLElement;
      const last = focusable[focusable.length - 1] as HTMLElement;
      const focused = document.activeElement;
      if (event.shiftKey) {
        if (focused === first || !dialog.contains(focused)) {
          event.preventDefault();
          last.focus();
        }
      } else if (focused === last || !dialog.contains(focused)) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', handleDocumentKeyDown, true);
    return () => document.removeEventListener('keydown', handleDocumentKeyDown, true);
  }, [onClose]);

  useEffect(() => {
    const controller = new AbortController();
    setFiles(null);
    setListError('');
    void api
      .listWorkspaceFiles(token, orgId, workspaceId, path, controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted) {
          setFiles(items);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFiles([]);
          setListError('无法读取工作区目录');
        }
      });
    return () => controller.abort();
  }, [orgId, path, revision, token, workspaceId]);

  useEffect(() => {
    if (creating) {
      nameRef.current?.focus();
    }
  }, [creating]);

  function navigate(next: string) {
    setCreating(false);
    setFolderName('');
    setCreateError('');
    setPath(normalizePath(next));
  }

  async function createFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = folderName.trim();
    if (!name || creatingBusy) {
      return;
    }
    setCreatingBusy(true);
    setCreateError('');
    try {
      await api.createWorkspaceFolder(
        token,
        orgId,
        workspaceId,
        joinPath(path, name),
        new AbortController().signal,
      );
      setFolderName('');
      setCreating(false);
      setRevision((value) => value + 1);
    } catch {
      setCreateError('无法创建文件夹，请稍后重试。');
    } finally {
      setCreatingBusy(false);
    }
  }

  const segments = path ? path.split('/') : [];
  const folders = files?.filter((file) => file.isDir) ?? [];

  return (
    <div className="xunxing-directory-backdrop">
      <section
        ref={dialogRef}
        className="xunxing-directory"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-label="选择工作目录"
        tabIndex={-1}
      >
        <header className="xunxing-directory-head">
          <h3 id={titleId}>选择工作目录</h3>
          <button
            ref={closeRef}
            type="button"
            className="xunxing-icon-button"
            aria-label="关闭目录选择"
            title="关闭"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <nav className="xunxing-directory-crumbs" aria-label="目录路径">
          <button type="button" onClick={() => navigate('')} disabled={path === ''}>
            工作区根目录
          </button>
          {segments.map((segment, index) => {
            const segmentPath = segments.slice(0, index + 1).join('/');
            const current = index === segments.length - 1;
            return (
              <span key={segmentPath} className="xunxing-directory-crumb">
                <span aria-hidden="true">/</span>
                <button type="button" onClick={() => navigate(segmentPath)} disabled={current}>
                  {segment}
                </button>
              </span>
            );
          })}
        </nav>

        <div
          id={listId}
          className="xunxing-directory-list"
          aria-label="目录列表"
          aria-busy={files === null || undefined}
        >
          {listError ? (
            <div className="xunxing-directory-state" data-tone="error" role="alert">
              <CircleAlert size={20} strokeWidth={1.5} aria-hidden="true" />
              <span>{listError}</span>
              <button type="button" onClick={() => setRevision((value) => value + 1)}>
                重试
              </button>
            </div>
          ) : files === null ? (
            <div className="xunxing-directory-state" role="status">
              <LoaderCircle size={18} className="spin" aria-hidden="true" />
              <span>正在读取目录…</span>
            </div>
          ) : folders.length === 0 ? (
            <p className="xunxing-directory-empty">这个目录没有子文件夹。</p>
          ) : (
            <ul className="xunxing-directory-items">
              {folders.map((folder) => (
                <li key={folder.path}>
                  <button type="button" onClick={() => navigate(folder.path)}>
                    <Folder size={15} aria-hidden="true" />
                    <span>{folder.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="xunxing-directory-foot">
          <div className="xunxing-directory-tools">
            {path ? (
              <button type="button" onClick={() => navigate(parentPath(path))}>
                <ChevronLeft size={14} aria-hidden="true" />
                上一级
              </button>
            ) : null}
            {creating ? (
              <form className="xunxing-directory-create" onSubmit={createFolder}>
                <input
                  ref={nameRef}
                  type="text"
                  aria-label="文件夹名称"
                  placeholder="文件夹名称"
                  value={folderName}
                  spellCheck={false}
                  onChange={(event) => setFolderName(event.target.value)}
                />
                <button
                  type="submit"
                  className="xunxing-directory-create-submit"
                  disabled={creatingBusy || !folderName.trim()}
                >
                  {creatingBusy ? (
                    <LoaderCircle size={13} className="spin" aria-hidden="true" />
                  ) : (
                    '创建'
                  )}
                </button>
              </form>
            ) : (
              <button type="button" onClick={() => setCreating(true)}>
                <Plus size={14} aria-hidden="true" />
                新建文件夹
              </button>
            )}
          </div>
          {createError ? (
            <p className="xunxing-directory-error" role="alert">
              {createError}
            </p>
          ) : null}
          {error ? (
            <p className="xunxing-directory-error" role="alert">
              {error}
            </p>
          ) : null}
          <button
            type="button"
            className="xunxing-directory-select"
            disabled={busy}
            onClick={() => onSelect(path)}
          >
            选择当前目录
          </button>
        </footer>
      </section>
    </div>
  );
}
