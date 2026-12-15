export function ResourceNotice({
  status,
  topic,
  onRetry,
}: {
  status: 'loading' | 'forbidden' | 'error';
  topic: string;
  onRetry: () => void;
}) {
  if (status === 'loading') {
    return (
      <p role="status" className="portal-console-muted">
        正在加载{topic}…
      </p>
    );
  }
  if (status === 'forbidden') {
    return <p className="portal-console-muted">当前账号没有查看{topic}的权限。</p>;
  }
  return (
    <div className="portal-console-actions">
      <p className="portal-console-error" role="alert">
        {topic}暂时无法加载。
      </p>
      <button className="portal-console-button" type="button" onClick={onRetry}>
        重新加载
      </button>
    </div>
  );
}

export function FormFeedback({ error, success }: { error: string; success?: string }) {
  return (
    <>
      {error && (
        <p role="alert" className="portal-console-error">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="portal-console-success">
          {success}
        </p>
      )}
    </>
  );
}
