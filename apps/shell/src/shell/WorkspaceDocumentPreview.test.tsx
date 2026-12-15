import { Blob as NodeBlob } from 'node:buffer';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkspaceDocumentPreview from './WorkspaceDocumentPreview';
import { ascii, blobOf, docxFixture, xlsxFixture } from './documentPreview.fixtures';

beforeEach(() => vi.stubGlobal('Blob', NodeBlob));
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

describe('WorkspaceDocumentPreview', () => {
  it('renders Markdown with GFM tables while dropping raw HTML and remote images', async () => {
    const source = [
      '# 文档标题',
      '',
      '<script>window.__preview = true</script>',
      '',
      '![远程图](https://example.com/tracker.png)',
      '',
      '| 项目 | 数量 |',
      '| --- | --- |',
      '| 标讯 | 12 |',
    ].join('\n');
    const { container } = render(
      <WorkspaceDocumentPreview name="notes.md" kind="markdown" blob={new Blob([source])} />,
    );

    expect(await screen.findByRole('heading', { level: 1, name: '文档标题' })).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '项目' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '12' })).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('[图片：远程图]')).toBeInTheDocument();
  });

  it('renders DOCX headings, paragraphs and tables', async () => {
    render(<WorkspaceDocumentPreview name="plan.docx" kind="docx" blob={blobOf(docxFixture())} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Project Plan' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Hello world')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Alpha' })).toBeInTheDocument();
  });

  it('renders one XLSX sheet at a time with shared strings and cached values', async () => {
    render(
      <WorkspaceDocumentPreview name="budget.xlsx" kind="xlsx" blob={blobOf(xlsxFixture())} />,
    );

    const selector = await screen.findByRole('combobox', { name: '工作表' });
    expect(screen.getByRole('option', { name: 'Budget', selected: true })).toBeInTheDocument();
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(screen.getByRole('columnheader', { name: 'A' })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: '1' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: '10 Alpha 42' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: '11 TRUE 42' })).toBeInTheDocument();
    expect(screen.getAllByRole('cell', { name: '42' })).toHaveLength(2);
    expect(screen.queryByRole('cell', { name: 'Year total' })).not.toBeInTheDocument();

    fireEvent.change(selector, { target: { value: '1' } });
    expect(screen.getByRole('option', { name: 'Summary', selected: true })).toBeInTheDocument();
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(screen.getByRole('cell', { name: 'Year total' })).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: 'Alpha' })).not.toBeInTheDocument();
  });

  it('hands validated PDF bytes to the browser and revokes the object URL', async () => {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:preview');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revokeObjectURL,
    });

    const { container, unmount } = render(
      <WorkspaceDocumentPreview
        name="manual.pdf"
        kind="pdf"
        blob={blobOf(ascii('%PDF-1.7\n%%EOF\n'), 'application/pdf')}
      />,
    );

    const fallback = await screen.findByRole('link', { name: '下载 PDF' });
    expect(fallback).toHaveAttribute('href', 'blob:preview');
    expect(fallback).toHaveAttribute('download', 'manual.pdf');

    const object = container.querySelector('object');
    expect(object).toHaveAttribute('type', 'application/pdf');
    expect(object).toHaveAttribute('data', 'blob:preview');

    const created = createObjectURL.mock.calls[0]?.[0];
    expect(created).toBeInstanceOf(Blob);
    expect(created?.type).toBe('application/pdf');

    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  });

  it('falls back to a download action for malformed documents', async () => {
    render(
      <WorkspaceDocumentPreview name="broken.docx" kind="docx" blob={blobOf(ascii('not a zip'))} />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('无法预览');
    expect(screen.getByRole('button', { name: '下载文件' })).toBeInTheDocument();
  });
});
