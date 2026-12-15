import { useEffect, useState } from 'react';
import { api, type ApiWorkspace, type ApiWorkspaceFile } from '../../api/client';

export default function WorkspaceFilePicker({
  token,
  orgId,
  disabled,
  share,
}: {
  token: string;
  orgId: string;
  disabled: boolean;
  share: (workspaceId: string, path: string) => void;
}) {
  const [workspaces, setWorkspaces] = useState<ApiWorkspace[]>();
  const [selected, setSelected] = useState('');
  const [folder, setFolder] = useState('');
  const [files, setFiles] = useState<ApiWorkspaceFile[]>();
  const [filePath, setFilePath] = useState('');
  const [error, setError] = useState('');
  const workspaceId = selected || workspaces?.[0]?.id;
  useEffect(() => {
    const controller = new AbortController();
    void api
      .listWorkspaces(token, orgId, controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted)
          setWorkspaces(items.filter((workspace) => workspace.orgId === orgId));
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('无法读取可用工作区。请关闭后重试。');
      });
    return () => controller.abort();
  }, [token, orgId]);

  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    void api
      .listWorkspaceFiles(token, orgId, workspaceId, folder, controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted) setFiles(items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('无法读取该目录，请更换工作区或返回上一级。');
      });
    return () => controller.abort();
  }, [token, orgId, workspaceId, folder]);

  function changeFolder(next: string) {
    setError('');
    setFiles(undefined);
    setFilePath('');
    setFolder(next);
  }

  return (
    <form
      className="collaboration-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (workspaceId && filePath) share(workspaceId, filePath);
      }}
    >
      {error && <p role="alert">{error}</p>}
      {!workspaces && !error && <p role="status">正在读取工作区…</p>}
      {workspaces?.length === 0 && <p role="status">暂无可读的文件工作区。</p>}
      {!!workspaces?.length && (
        <label>
          文件工作区
          <select
            value={workspaceId}
            disabled={disabled}
            onChange={(event) => {
              if (event.target.value !== workspaceId) {
                setSelected(event.target.value);
                changeFolder('');
              }
            }}
          >
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.kind === 'personal'
                  ? '个人工作区'
                  : '团队工作区 ' + workspace.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
      )}
      {folder && (
        <button
          type="button"
          className="collaboration-secondary"
          disabled={disabled}
          onClick={() => changeFolder(folder.split('/').slice(0, -1).join('/'))}
        >
          返回上一级
        </button>
      )}
      {workspaceId && !files && !error && <p role="status">正在读取文件…</p>}
      {files?.length === 0 && <p role="status">这个目录没有文件或文件夹。</p>}
      <ul className="collaboration-picker">
        {files
          ?.filter((file) => file.isDir)
          .map((file) => (
            <li key={file.path}>
              <button
                type="button"
                className="collaboration-secondary"
                disabled={disabled}
                onClick={() => changeFolder(file.path)}
              >
                打开文件夹 {file.name}
              </button>
            </li>
          ))}
      </ul>
      {!!files?.some((file) => !file.isDir) && (
        <label>
          共享文件
          <select
            value={filePath}
            disabled={disabled}
            onChange={(event) => setFilePath(event.target.value)}
          >
            <option value="">选择文件</option>
            {files
              .filter((file) => !file.isDir)
              .map((file) => (
                <option key={file.path} value={file.path}>
                  {file.name}
                </option>
              ))}
          </select>
        </label>
      )}
      <button type="submit" className="collaboration-primary" disabled={!filePath || disabled}>
        复制到房间
      </button>
    </form>
  );
}
