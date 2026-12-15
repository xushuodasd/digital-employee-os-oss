import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleDownload } from './ConsoleDownload';

function mockInstaller(desktopDownloadUrl?: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ desktopDownloadUrl }))),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('控制台下载', () => {
  it.each([undefined, 'javascript:alert(1)'])(
    'offers no installer action for a missing or unsupported URL (%s)',
    async (desktopDownloadUrl) => {
      mockInstaller(desktopDownloadUrl);
      render(<ConsoleDownload />);

      expect(await screen.findByText('当前部署暂未发布 Windows 安装包。')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: '下载 Windows 版' })).not.toBeInTheDocument();
    },
  );

  it('links to a configured HTTPS Windows installer', async () => {
    mockInstaller('https://downloads.example.test/qiyao.zip');
    render(<ConsoleDownload />);

    expect(await screen.findByRole('link', { name: '下载 Windows 版' })).toHaveAttribute(
      'href',
      'https://downloads.example.test/qiyao.zip',
    );
  });
});
