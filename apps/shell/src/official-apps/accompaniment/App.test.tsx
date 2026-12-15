import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';

const app: ApiApp = {
  id: 'official-accompaniment',
  name: '赛博伴奏器',
  entry: 'apps/official-accompaniment',
  version: '1.0.0',
  type: 'native',
  category: 'content',
  permissions: ['app.open'],
  distribution: 'builtin',
  installed: true,
  plan: 'free',
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

beforeEach(() => {
  let data: ApiOfficialAppUserState = { revision: 0, data: {} };
  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async () => data);
  vi.spyOn(api, 'saveOfficialAppState').mockImplementation(async (_token, _org, _app, input) => {
    data = { revision: input.revision + 1, data: structuredClone(input.data) };
    return data;
  });
  useSessionStore.setState({
    status: 'signedIn',
    token: 'owner',
    user: {
      id: 'owner',
      orgId: 'demo',
      email: 'owner@example.test',
      displayName: 'Owner',
      roles: ['owner'],
    },
    apps: [app],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function webAudioBoundary() {
  const start = vi.fn();
  const stop = vi.fn();
  const close = vi.fn().mockResolvedValue(undefined);
  const disconnect = vi.fn();
  const resume = vi.fn().mockResolvedValue(undefined);
  const createOscillator = vi.fn(() => ({
    frequency: { value: 0 },
    type: '',
    connect: vi.fn(),
    disconnect,
    start,
    stop,
    onended: null,
  }));
  class BrowserAudio {
    destination = {};
    currentTime = 0;
    createOscillator = createOscillator;
    createGain = vi.fn(() => ({
      gain: { value: 1, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect,
    }));
    resume = resume;
    close = close;
  }
  vi.stubGlobal('AudioContext', BrowserAudio);
  return { start, stop, close, disconnect, resume, createOscillator };
}

it('schedules a pitched chord from a user gesture and closes every allocated context', async () => {
  const audio = webAudioBoundary();
  const view = render(<App />);
  await screen.findByRole('button', { name: '开始伴奏' });
  expect(audio.resume).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '开始伴奏' }));
  await screen.findByRole('button', { name: '停止伴奏' });
  expect(audio.createOscillator).toHaveBeenCalled();
  expect(audio.start).toHaveBeenCalled();
  const pitches = audio.createOscillator.mock.results.map(({ value }) =>
    Math.round(value.frequency.value),
  );
  expect(pitches).toEqual(expect.arrayContaining([131, 262, 330, 392]));
  fireEvent.click(screen.getByRole('button', { name: '停止伴奏' }));
  expect(audio.close).toHaveBeenCalledTimes(1);
  expect(audio.disconnect).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '开始伴奏' }));
  await screen.findByRole('button', { name: '停止伴奏' });
  view.unmount();
  expect(audio.close).toHaveBeenCalledTimes(2);
});

it('persists tempo, meter, key and rhythm once a valid setup is saved', async () => {
  webAudioBoundary();
  const view = render(<App />);
  await screen.findByRole('button', { name: '开始伴奏' });
  change('速度（BPM）', '0');
  expect(screen.getByRole('button', { name: '开始伴奏' })).toBeDisabled();
  change('速度（BPM）', '118');
  change('拍号', '3/4');
  change('主音', 'A');
  change('调式', 'minor');
  change('节奏', 'arpeggio');
  fireEvent.click(screen.getByRole('button', { name: '保存伴奏配置' }));
  await screen.findByText('伴奏配置已保存');
  view.unmount();
  render(<App />);
  await waitFor(() => expect(screen.getByLabelText('速度（BPM）')).toHaveValue('118'));
  expect(screen.getByLabelText('拍号')).toHaveValue('3/4');
  expect(screen.getByLabelText('主音')).toHaveValue('A');
  expect(screen.getByLabelText('调式')).toHaveValue('minor');
  expect(screen.getByLabelText('节奏')).toHaveValue('arpeggio');
});
