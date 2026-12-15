import { AudioLines, Play, RotateCcw, Save, Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDesktopStore } from '../../shell/desktopStore';
import { useOfficialAppState } from '../useOfficialAppState';
import { startAccompaniment, type AccompanimentPlayer } from './audio';
import { accompanimentId } from './manifest';
import {
  decodeSetup,
  keys,
  meterInfo,
  meters,
  modes,
  parseTempo,
  phrase,
  rhythms,
  type Setup,
} from './music';
import './accompaniment.css';

type SettingsStore = ReturnType<typeof useOfficialAppState<Setup>>;

export default function App() {
  const state = useOfficialAppState(accompanimentId, decodeSetup);
  return (
    <div className="accompaniment">
      {state.data && state.scopeKey !== null ? (
        <Player key={state.scopeKey} state={state} initial={state.data} />
      ) : (
        <section className="accompaniment-placeholder">
          <AudioLines aria-hidden="true" />
          <h1>赛博伴奏器</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问伴奏配置。' : '正在读取伴奏配置。'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function Player({ state, initial }: { state: SettingsStore; initial: Setup }) {
  const [setup, setSetup] = useState(initial);
  const [tempo, setTempo] = useState(String(initial.bpm));
  const [transport, setTransport] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [position, setPosition] = useState<{ beat: number; bar: number }>();
  const [audioError, setAudioError] = useState('');
  const player = useRef<AccompanimentPlayer | undefined>(undefined);
  const currentBpm = parseTempo(tempo);
  const { beats } = meterInfo(setup.meter, setup.bpm);
  const isDirty = JSON.stringify(setup) !== JSON.stringify(state.data);
  const busy = state.status === 'saving' || state.status === 'loading';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const chordNames = phrase(setup).map(({ name }) => name);

  const stopAudio = useCallback(() => {
    const active = player.current;
    player.current = undefined;
    active?.stop();
    setTransport('idle');
    setPosition(undefined);
  }, []);

  useEffect(() => {
    function stopHidden() {
      if (document.hidden) stopAudio();
    }
    document.addEventListener('visibilitychange', stopHidden);
    const unsubscribe = useDesktopStore.subscribe(({ windows }, previous) => {
      const hadWindow = previous.windows.some(
        ({ appId, minimized }) => appId === accompanimentId && !minimized,
      );
      const hasWindow = windows.some(
        ({ appId, minimized }) => appId === accompanimentId && !minimized,
      );
      if (hadWindow && !hasWindow) stopAudio();
    });
    return () => {
      document.removeEventListener('visibilitychange', stopHidden);
      unsubscribe();
      player.current?.stop();
      player.current = undefined;
    };
  }, [stopAudio]);

  useEffect(() => {
    player.current?.update(setup);
  }, [setup]);

  async function play() {
    if (player.current || currentBpm === null) return;
    setAudioError('');
    setTransport('loading');
    try {
      const audio = startAccompaniment(setup, (beat, bar) => setPosition({ beat, bar }));
      player.current = audio;
      try {
        await audio.ready;
      } catch (error) {
        if (player.current !== audio) return;
        throw error;
      }
      if (player.current === audio) setTransport('playing');
    } catch {
      stopAudio();
      setAudioError('无法启动音频。请确认浏览器允许此网页播放声音，再试一次。');
    }
  }

  function change<K extends keyof Setup>(key: K, value: Setup[K]) {
    setSetup((current) => ({ ...current, [key]: value }));
  }

  function changeTempo(value: string) {
    setTempo(value);
    const bpm = parseTempo(value);
    if (bpm !== null) change('bpm', bpm);
  }

  async function reload() {
    const loaded = await state.reload();
    if (loaded) {
      stopAudio();
      setSetup(loaded);
      setTempo(String(loaded.bpm));
    }
  }

  return (
    <>
      <header className="accompaniment-header">
        <h1>
          <AudioLines size={22} aria-hidden="true" /> 赛博伴奏器
        </h1>
        <button
          type="button"
          disabled={busy || needsReload || !isDirty || currentBpm === null}
          onClick={() => void state.save(setup)}
        >
          <Save size={15} aria-hidden="true" /> 保存伴奏配置
        </button>
      </header>
      <p className="accompaniment-status" role="status">
        {busy
          ? state.status === 'saving'
            ? '正在保存…'
            : '正在读取…'
          : isDirty || currentBpm === null
            ? '有未保存的更改'
            : state.revision
              ? '伴奏配置已保存'
              : ''}
      </p>
      {state.error && (
        <p className="accompaniment-error" role="alert">
          {state.error.message}
          {needsReload && (
            <button type="button" disabled={busy} onClick={() => void reload()}>
              <RotateCcw size={14} aria-hidden="true" /> 载入已保存版本
            </button>
          )}
        </p>
      )}
      <section className="accompaniment-stage" aria-label="伴奏播放">
        <div className="accompaniment-readout">
          <div className="accompaniment-bpm">
            <strong>{setup.bpm}</strong>
            <span>BPM</span>
          </div>
          <p>
            {setup.key} {modes.find(({ id }) => id === setup.mode)?.name} · {setup.meter}
          </p>
        </div>
        <div className="accompaniment-monitor">
          <ol aria-label="循环和弦" className="accompaniment-chords">
            {chordNames.map((name, index) => (
              <li
                key={index}
                data-active={transport === 'playing' && position?.bar === index ? '' : undefined}
              >
                {name}
              </li>
            ))}
          </ol>
          <ol aria-label="小节拍点" className="accompaniment-beats">
            {Array.from({ length: beats }, (_, index) => (
              <li
                key={index}
                data-active={transport === 'playing' && position?.beat === index ? '' : undefined}
              >
                {index + 1}
              </li>
            ))}
          </ol>
        </div>
        <div className="accompaniment-transport">
          {transport === 'idle' ? (
            <button type="button" onClick={() => void play()} disabled={currentBpm === null}>
              <Play size={19} fill="currentColor" aria-hidden="true" /> 开始伴奏
            </button>
          ) : (
            <button type="button" onClick={stopAudio}>
              <Square size={17} fill="currentColor" aria-hidden="true" />{' '}
              {transport === 'loading' ? '取消启动' : '停止伴奏'}
            </button>
          )}
          {audioError && <p role="alert">{audioError}</p>}
        </div>
      </section>
      <section className="accompaniment-controls" aria-label="伴奏配置">
        <div className="accompaniment-tempo">
          <label>
            速度（BPM）
            <input
              inputMode="numeric"
              value={tempo}
              onChange={(event) => changeTempo(event.target.value)}
              aria-invalid={currentBpm === null}
            />
          </label>
          <input
            type="range"
            min={40}
            max={220}
            value={setup.bpm}
            aria-label="滑动调整速度"
            onChange={(event) => changeTempo(event.target.value)}
          />
          {currentBpm === null && <p role="alert">请输入 40 到 220 的整数。</p>}
          {setup.meter === '6/8' && <p>6/8 拍按八分音符显示拍点。</p>}
        </div>
        <label>
          拍号
          <select
            value={setup.meter}
            onChange={(event) => {
              const meter = meters.find((item) => item === event.target.value);
              if (meter) change('meter', meter);
            }}
          >
            {meters.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>
        <label>
          主音
          <select
            value={setup.key}
            onChange={(event) => {
              const key = keys.find((item) => item === event.target.value);
              if (key) change('key', key);
            }}
          >
            {keys.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>
        <label>
          调式
          <select
            value={setup.mode}
            onChange={(event) => {
              const mode = modes.find(({ id }) => id === event.target.value);
              if (mode) change('mode', mode.id);
            }}
          >
            {modes.map(({ id, name }) => (
              <option value={id} key={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          节奏
          <select
            value={setup.rhythm}
            onChange={(event) => {
              const rhythm = rhythms.find(({ id }) => id === event.target.value);
              if (rhythm) change('rhythm', rhythm.id);
            }}
          >
            {rhythms.map(({ id, name }) => (
              <option value={id} key={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </section>
    </>
  );
}
