import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import XunxingMarkdown from './XunxingMarkdown';

describe('XunxingMarkdown', () => {
  it('renders the reading hierarchy and GFM tables', () => {
    const source = [
      '# 本周周报',
      '',
      '本周**重点**如下：',
      '',
      '- 新增标讯 12 条',
      '- 风险提醒 2 条',
      '',
      '`bids.search` 用于检索。',
      '',
      '```ts',
      'const total = 12;',
      '```',
      '',
      '| 项目 | 数量 |',
      '| --- | --- |',
      '| 标讯 | 12 |',
      '| 风险 | 2 |',
    ].join('\n');

    render(<XunxingMarkdown source={source} />);

    expect(screen.getByRole('heading', { level: 1, name: '本周周报' })).toBeInTheDocument();
    expect(screen.getByText('重点')).toHaveProperty('tagName', 'STRONG');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('bids.search')).toHaveProperty('tagName', 'CODE');
    expect(screen.getByText('const total = 12;')).toHaveProperty('tagName', 'CODE');
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '项目' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '12' })).toBeInTheDocument();
  });

  it('drops raw HTML and remote images', () => {
    const { container } = render(
      <XunxingMarkdown
        source={[
          '<script>window.__xunxing = true</script>',
          '<img src="https://example.com/tracker.png" alt="远程图">',
          '<h2>原始标题</h2>',
          '',
          '![远程图片](https://example.com/image.png)',
          '',
          '正常文本',
        ].join('\n')}
      />,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByText('原始标题')).not.toBeInTheDocument();
    expect(screen.queryByText('远程图')).not.toBeInTheDocument();
    expect(screen.getByText('正常文本')).toBeInTheDocument();
  });

  it('only links absolute web URLs and opens them in a new tab', () => {
    render(
      <XunxingMarkdown
        source={[
          '[安全链接](https://example.com/docs)',
          '',
          '[危险链接](javascript:alert(1))',
          '',
          '[相对链接](/workspace/files)',
        ].join('\n')}
      />,
    );

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', 'https://example.com/docs');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noreferrer noopener');
    expect(screen.getByText('危险链接')).toBeInTheDocument();
    expect(screen.getByText('相对链接')).toBeInTheDocument();
  });
});
