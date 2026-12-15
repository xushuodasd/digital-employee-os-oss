import { Download, FileWarning, LoaderCircle } from 'lucide-react';
import { createElement, useEffect, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  loadPreview,
  PreviewError,
  saveBlobDownload,
  type DocxBlock,
  type PreviewDocument,
  type PreviewKind,
  type WorkbookSheet,
} from './documentPreview';

function safeHref(value: string | undefined): string | null {
  const url = value?.trim();
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

const markdownComponents: Components = {
  a({ href, children, node: _node, ...rest }) {
    const safe = safeHref(href);
    if (!safe) {
      return <span className="document-preview-link-blocked">{children}</span>;
    }
    return (
      <a {...rest} href={safe} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  },
  // Never let document content pull a remote image into the preview.
  img({ alt }) {
    return (
      <span className="document-preview-image">{alt ? `[图片：${alt}]` : '[图片未加载]'}</span>
    );
  },
  table({ children, node: _node, ...rest }) {
    return (
      <div className="document-preview-table">
        <table {...rest}>{children}</table>
      </div>
    );
  },
};

function MarkdownBody({ source }: { source: string }) {
  return (
    <div className="document-preview-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        urlTransform={(url) => safeHref(url) ?? ''}
        components={markdownComponents}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}

function PdfBody({ blob, name }: { blob: Blob; name: string }) {
  const [url, setUrl] = useState('');

  useEffect(() => {
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);

  if (!url) {
    return (
      <p className="document-preview-note" role="status">
        正在准备 PDF…
      </p>
    );
  }

  return (
    <div className="document-preview-pdf">
      <object data={url} type="application/pdf" aria-label={`PDF ${name}`}>
        <p className="document-preview-note" role="status">
          当前浏览器无法内嵌显示 PDF。
        </p>
      </object>
      <p className="document-preview-note">
        无法显示时，请
        <a href={url} download={name}>
          下载 PDF
        </a>
        查看。
      </p>
    </div>
  );
}

function DocxBody({ blocks, truncated }: { blocks: DocxBlock[]; truncated: boolean }) {
  if (blocks.length === 0) {
    return <p className="document-preview-note">此文档没有可显示的文本。</p>;
  }

  return (
    <div className="document-preview-docx">
      {blocks.map((block, index) => {
        if (block.type === 'heading') {
          const level = Math.min(6, Math.max(1, block.level));
          return createElement(`h${level}`, { key: index }, block.text);
        }
        if (block.type === 'paragraph') {
          return <p key={index}>{block.text}</p>;
        }
        return (
          <div className="document-preview-table" key={index}>
            <table>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
      {truncated && <p className="document-preview-note">内容较多，仅显示部分预览。</p>}
    </div>
  );
}

function columnName(index: number): string {
  let value = index + 1;
  let name = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function XlsxBody({ sheets, truncated }: { sheets: WorkbookSheet[]; truncated: boolean }) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const sheet = sheets[selectedIndex] ?? sheets[0];
  if (!sheet) return <p className="document-preview-note">此工作簿没有可显示的工作表。</p>;
  const columns = sheet.rows.reduce((maximum, row) => Math.max(maximum, row.values.length), 0);

  return (
    <div className="document-preview-xlsx">
      {sheets.length > 1 && (
        <label className="document-preview-sheet-picker">
          工作表
          <select
            value={selectedIndex}
            onChange={(event) => setSelectedIndex(event.currentTarget.selectedIndex)}
          >
            {sheets.map((option, index) => (
              <option key={index} value={index}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <section key={selectedIndex} aria-label={`工作表 ${sheet.name}`}>
        {sheets.length === 1 && <h3>{sheet.name}</h3>}
        {columns === 0 ? (
          <p className="document-preview-note">此工作表没有可显示的单元格。</p>
        ) : (
          <div className="document-preview-table">
            <table aria-label={sheet.name}>
              <thead>
                <tr>
                  <th scope="col" aria-label="行号" />
                  {Array.from({ length: columns }, (_, index) => (
                    <th scope="col" key={index}>
                      {columnName(index)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sheet.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    <th scope="row">{row.number}</th>
                    {Array.from({ length: columns }, (_, column) => (
                      <td key={column}>{row.values[column] ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {sheet.truncated && (
          <p className="document-preview-note">此工作表内容较多，仅显示部分预览。</p>
        )}
      </section>
      {truncated && <p className="document-preview-note">工作簿内容较多，仅显示部分预览。</p>}
    </div>
  );
}

function previewFailureMessage(error: unknown): string {
  if (error instanceof PreviewError) {
    if (error.code === 'too-large') {
      return '文件过大或内容过多，无法在预览中显示，请下载查看。';
    }
    if (error.code === 'unsupported') return '此文件暂不支持预览，请下载查看。';
    return '文件内容无效或已损坏，无法预览，请下载查看。';
  }
  return '无法预览此文件，请下载查看。';
}

type PreviewState =
  | { status: 'loading' }
  | { status: 'ready'; document: PreviewDocument }
  | { status: 'error'; message: string };

export default function WorkspaceDocumentPreview({
  name,
  kind,
  blob,
}: {
  name: string;
  kind: PreviewKind;
  blob: Blob;
}) {
  const [state, setState] = useState<PreviewState>({ status: 'loading' });

  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    void loadPreview(kind, blob).then(
      (document) => {
        if (active) setState({ status: 'ready', document });
      },
      (error: unknown) => {
        if (active) setState({ status: 'error', message: previewFailureMessage(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [blob, kind]);

  if (state.status === 'loading') {
    return (
      <div className="document-preview" data-state="loading">
        <div className="document-preview-status" role="status">
          <LoaderCircle size={24} aria-hidden="true" />
          正在解析文档…
        </div>
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className="document-preview" data-state="error">
        <div className="document-preview-status" data-state="error">
          <FileWarning size={24} aria-hidden="true" />
          <p role="alert">{state.message}</p>
          <button type="button" onClick={() => saveBlobDownload(blob, name)}>
            <Download size={15} aria-hidden="true" />
            下载文件
          </button>
        </div>
      </div>
    );
  }

  const document = state.document;
  let content: ReactNode = null;
  switch (document.kind) {
    case 'text':
      content = <pre className="document-preview-text">{document.text}</pre>;
      break;
    case 'markdown':
      content = <MarkdownBody source={document.text} />;
      break;
    case 'pdf':
      content = <PdfBody blob={document.blob} name={name} />;
      break;
    case 'docx':
      content = <DocxBody blocks={document.blocks} truncated={document.truncated} />;
      break;
    case 'xlsx':
      content = <XlsxBody sheets={document.sheets} truncated={document.truncated} />;
      break;
    default:
      break;
  }

  return (
    <div className="document-preview" data-kind={document.kind}>
      {content}
    </div>
  );
}
