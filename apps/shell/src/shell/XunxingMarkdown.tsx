import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * Only absolute web links survive. Relative targets, `javascript:`, `data:`
 * and every other scheme are neutralised so assistant output cannot pull the
 * reader out of the window or execute a payload.
 */
function safeHref(value: string | undefined): string | null {
  const url = value?.trim();
  if (!url) {
    return null;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

const components: Components = {
  a({ href, children, node: _node, ...rest }) {
    const safe = safeHref(href);
    if (!safe) {
      return <span className="xunxing-md-link-blocked">{children}</span>;
    }
    return (
      <a {...rest} href={safe} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  },
  // Remote images would reach the network; artifact images are never part of
  // the conversation contract, so they are dropped entirely.
  img() {
    return null;
  },
  table({ children, node: _node, ...rest }) {
    return (
      <div className="xunxing-md-table">
        <table {...rest}>{children}</table>
      </div>
    );
  },
};

export default function XunxingMarkdown({ source }: { source: string }) {
  return (
    <div className="xunxing-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        urlTransform={(url) => safeHref(url) ?? ''}
        components={components}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
