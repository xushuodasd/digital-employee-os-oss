import { describe, expect, it } from 'vitest';
import {
  captureIssue,
  chooseMimeType,
  decodeSettings,
  DEFAULT_SETTINGS,
  describeSource,
  extensionForMime,
  formatBytes,
  formatDuration,
  recordingFileName,
  reviewSettings,
  SETTINGS_VERSION,
} from './recorder';

describe('recorder settings', () => {
  it('starts from defaults and validates a complete persisted payload', () => {
    expect(decodeSettings({})).toEqual(DEFAULT_SETTINGS);
    expect(
      decodeSettings({ version: 1, name: '  周会录屏  ', format: 'webm', audio: true }),
    ).toEqual({ version: 1, name: '周会录屏', format: 'webm', audio: true });
  });

  it('rejects an unknown version, empty name, bad format or non-boolean audio', () => {
    expect(() =>
      decodeSettings({ version: 2, name: '周会录屏', format: 'webm', audio: false }),
    ).toThrow('无法读取此版本的录屏设置');
    expect(() => decodeSettings({ version: 1, name: '   ', format: 'webm', audio: false })).toThrow(
      '无法读取此版本的录屏设置',
    );
    expect(() =>
      decodeSettings({ version: 1, name: '周会录屏', format: 'gif', audio: false }),
    ).toThrow('无法读取此版本的录屏设置');
    expect(() =>
      decodeSettings({ version: 1, name: '周会录屏', format: 'webm', audio: 'no' }),
    ).toThrow('无法读取此版本的录屏设置');
  });

  it('trims the name and flags an empty value before saving', () => {
    const reviewed = reviewSettings({
      version: SETTINGS_VERSION,
      name: '  周会录屏  ',
      format: 'mp4',
      audio: true,
    });
    expect(reviewed.valid).toBe(true);
    expect(reviewed.settings).toEqual({
      version: 1,
      name: '周会录屏',
      format: 'mp4',
      audio: true,
    });

    const empty = reviewSettings({ ...DEFAULT_SETTINGS, name: '   ' });
    expect(empty.valid).toBe(false);
    expect(empty.errors.name).toBe('请输入录像名称。');
  });
});

describe('recording formats', () => {
  it('prefers WebM in auto mode, then falls back to MP4', () => {
    expect(chooseMimeType('auto', (type) => type.startsWith('video/'))?.extension).toBe('webm');
    expect(chooseMimeType('auto', (type) => type === 'video/mp4')).toEqual({
      mimeType: 'video/mp4',
      extension: 'mp4',
    });
  });

  it('does not silently use another format when an explicit one is unsupported', () => {
    expect(chooseMimeType('webm', () => false)).toBeNull();
    expect(chooseMimeType('mp4', (type) => type.startsWith('video/webm'))).toBeNull();
    expect(chooseMimeType('mp4', (type) => type === 'video/mp4;codecs=avc1,mp4a.40.2')).toEqual({
      mimeType: 'video/mp4;codecs=avc1,mp4a.40.2',
      extension: 'mp4',
    });
  });

  it('derives the download extension from the mime type the recorder reports', () => {
    expect(extensionForMime('video/webm;codecs=vp9,opus', 'mp4')).toBe('webm');
    expect(extensionForMime('video/mp4;codecs=avc1', 'webm')).toBe('mp4');
    expect(extensionForMime('', 'webm')).toBe('webm');
  });
});

describe('recording helpers', () => {
  it('formats the live duration with hours only when needed', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(2_400)).toBe('00:02');
    expect(formatDuration(62_000)).toBe('01:02');
    expect(formatDuration(3_661_000)).toBe('1:01:01');
  });

  it('formats the recorded size for the result card', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('keeps a safe, bounded file name for the download', () => {
    expect(recordingFileName('周会 / 演示', 'webm')).toBe('周会 _ 演示.webm');
    expect(recordingFileName('  a<b>c:d  ', 'mp4')).toBe('a_b_c_d.mp4');
    expect(recordingFileName('   ', 'webm')).toBe('画板录屏.webm');
  });

  it('describes the source the user actually chose in the browser picker', () => {
    const track = {
      label: ' 合成画板 ',
      getSettings: () => ({ displaySurface: 'window' }),
    } as unknown as MediaStreamTrack;
    expect(describeSource(track)).toEqual({ label: '合成画板', surface: '应用窗口' });
    expect(describeSource(undefined)).toEqual({
      label: '已选择的共享内容',
      surface: '屏幕共享',
    });
  });
});

describe('capture failures', () => {
  it('turns a denied permission into a retryable recovery message', () => {
    const issue = captureIssue(new DOMException('Permission denied', 'NotAllowedError'));
    expect(issue.title).toBe('未获得屏幕共享权限');
    expect(issue.message).toContain('浏览器提示');
    expect(issue.retry).toBe(true);
  });

  it('keeps an unknown failure actionable', () => {
    const issue = captureIssue(new Error('boom'));
    expect(issue.title).toBe('无法开始录制');
    expect(issue.retry).toBe(true);
  });
});
