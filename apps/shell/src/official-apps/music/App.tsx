import {
  ArrowLeftRight,
  Check,
  Download,
  Music,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Square,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useDesktopStore } from '../../shell/desktopStore';
import { newId } from '../../shell/id';
import { useOfficialAppState } from '../useOfficialAppState';
import { MusicAudioError, startPlayback, type MusicPlayer } from './audio';
import {
  compose,
  generateOptions,
  sampleNotes,
  type Composition,
  type MusicOption,
} from './composition';
import { musicAppId } from './manifest';
import {
  ARRANGEMENTS,
  arrangementProfile,
  clipText,
  compareBriefs,
  decodeMusicProject,
  DURATIONS,
  KEYS,
  keyProfile,
  MAX_PURPOSE,
  MAX_TEMPO,
  MAX_VERSION_NAME,
  MAX_VERSIONS,
  MIN_TEMPO,
  MOODS,
  moodProfile,
  reviewMusicProject,
  type ArrangementId,
  type KeyId,
  type MoodId,
  type MusicBrief,
  type MusicProject,
  type MusicVersion,
} from './music';
import { renderWav, wavFileName } from './wav';
import './music.css';

type MusicState = ReturnType<typeof useOfficialAppState<MusicProject>>;
type PlayError = { message: string; id: string; brief: MusicBrief };

function displayName(version: MusicVersion): string {
  return version.name.trim() || '未命名版本';
}

function audioMessage(error: unknown): string {
  return error instanceof MusicAudioError ? error.message : '音频处理失败，请重试。';
}

export default function App() {
  const state = useOfficialAppState(musicAppId, decodeMusicProject);
  return (
    <div className="music-app">
      {state.data && state.scopeKey !== null ? (
        <MusicStudio key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="music-placeholder">
          <Music size={28} aria-hidden="true" />
          <h1>AI 音乐生成</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问音乐方案。' : '正在读取音乐方案…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function MusicStudio({ initial, state }: { initial: MusicProject; state: MusicState }) {
  const [draft, setDraft] = useState<MusicProject>(initial);
  const [options, setOptions] = useState<MusicOption[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [briefError, setBriefError] = useState('');
  const [notice, setNotice] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const [startingId, setStartingId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [playProgress, setPlayProgress] = useState(0);
  const [playError, setPlayError] = useState<PlayError | null>(null);
  const [playNotice, setPlayNotice] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exportNotice, setExportNotice] = useState('');
  const validationId = useId();
  const playerRef = useRef<MusicPlayer | null>(null);
  const playToken = useRef(0);

  const review = useMemo(() => reviewMusicProject(draft), [draft]);
  const comparable = review.project ?? draft;
  const currentSaved =
    state.revision !== null && JSON.stringify(comparable) === JSON.stringify(state.data);
  const hasContent = draft.versions.length > 0 || draft.brief.purpose.trim().length > 0;
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const selected = draft.versions.find((version) => version.id === draft.selectedId) ?? null;
  const editing = draft.versions.find((version) => version.id === editingId) ?? null;
  const comparison =
    draft.versions.find((version) => version.id === compareId && version.id !== draft.selectedId) ??
    null;
  const selectedBrief = selected?.brief;
  const comparisonBrief = comparison?.brief;
  const selectedComposition = useMemo(
    () => (selectedBrief ? compose(selectedBrief) : null),
    [selectedBrief],
  );
  const comparisonComposition = useMemo(
    () => (comparisonBrief ? compose(comparisonBrief) : null),
    [comparisonBrief],
  );
  const adoptedSeeds = useMemo(
    () => new Set(draft.versions.map((version) => version.brief.seed)),
    [draft.versions],
  );
  const validationMessage = briefError || (attempted && review.error ? review.error : '');

  const stopPlayback = useCallback((message?: string) => {
    playToken.current += 1;
    playerRef.current?.stop();
    playerRef.current = null;
    setStartingId(null);
    setPlayingId(null);
    setPlayProgress(0);
    if (message) setPlayNotice(message);
  }, []);

  useEffect(() => {
    function stopWhenHidden() {
      if (document.hidden && playerRef.current) {
        stopPlayback('页面切到后台，播放已停止。');
      }
    }
    document.addEventListener('visibilitychange', stopWhenHidden);
    const unsubscribe = useDesktopStore.subscribe(({ windows }, previous) => {
      const hadWindow = previous.windows.some(
        ({ appId, minimized }) => appId === musicAppId && !minimized,
      );
      const hasWindow = windows.some(({ appId, minimized }) => appId === musicAppId && !minimized);
      if (hadWindow && !hasWindow && playerRef.current) {
        stopPlayback('窗口已收起，播放已停止。');
      }
    });
    return () => {
      document.removeEventListener('visibilitychange', stopWhenHidden);
      unsubscribe();
      playToken.current += 1;
      playerRef.current?.stop();
      playerRef.current = null;
    };
  }, [stopPlayback]);

  async function playBrief(id: string, brief: MusicBrief) {
    const token = ++playToken.current;
    const previous = playerRef.current;
    playerRef.current = null;
    previous?.stop();
    setPlayError(null);
    setPlayNotice('');
    setStartingId(id);
    setPlayingId(null);
    setPlayProgress(0);
    const composition = compose(brief);
    try {
      const player = startPlayback(composition, {
        onProgress: (elapsed) => {
          if (playToken.current !== token) return;
          setPlayProgress(Math.min(1, elapsed / composition.durationSec));
        },
        onEnded: () => {
          if (playToken.current !== token) return;
          playerRef.current = null;
          setStartingId(null);
          setPlayingId(null);
          setPlayProgress(0);
        },
      });
      playerRef.current = player;
      await player.ready;
      if (playToken.current !== token) {
        player.stop();
        return;
      }
      setStartingId(null);
      setPlayingId(id);
    } catch (error) {
      if (playToken.current !== token) return;
      playerRef.current?.stop();
      playerRef.current = null;
      setStartingId(null);
      setPlayingId(null);
      setPlayProgress(0);
      setPlayError({ message: audioMessage(error), id, brief });
    }
  }

  function stopOptionPlayback() {
    if (playingId?.startsWith('option:') || startingId?.startsWith('option:')) stopPlayback();
  }

  function patchBrief(patch: Partial<MusicBrief>) {
    setDraft((previous) => ({ ...previous, brief: { ...previous.brief, ...patch } }));
    setOptions([]);
    setBriefError('');
    setNotice('');
    stopOptionPlayback();
  }

  function generate() {
    const purpose = draft.brief.purpose.trim();
    if (!purpose) {
      setBriefError('请先填写用途，再生成音乐选项。');
      return;
    }
    const brief = { ...draft.brief, purpose };
    setDraft((previous) => ({ ...previous, brief }));
    setOptions(generateOptions(brief));
    setBriefError('');
    setAttempted(false);
    setNotice(`已生成 3 个选项：同一简报与种子会得到相同旋律。`);
    stopOptionPlayback();
  }

  function reroll() {
    const purpose = draft.brief.purpose.trim();
    if (!purpose) {
      setBriefError('请先填写用途，再换一批种子。');
      return;
    }
    const seed = draft.brief.seed >= 0xffffffff ? 0 : draft.brief.seed + 1;
    const brief = { ...draft.brief, purpose, seed };
    setDraft((previous) => ({ ...previous, brief }));
    setBriefError('');
    setAttempted(false);
    stopOptionPlayback();
    if (editingId) {
      setNotice('已更换变体种子，点“更新版本”后应用到该版本。');
    } else {
      setOptions(generateOptions(brief));
      setNotice('已换一批种子，候选旋律会全部变化。');
    }
  }

  function adoptOption(option: MusicOption) {
    if (draft.versions.length >= MAX_VERSIONS) {
      setNotice(`最多保存 ${MAX_VERSIONS} 个版本，请先删除一个版本。`);
      return;
    }
    const version: MusicVersion = {
      id: newId(),
      name: clipText(option.name, MAX_VERSION_NAME),
      brief: option.brief,
    };
    stopPlayback();
    setDraft({
      ...draft,
      brief: option.brief,
      versions: [...draft.versions, version],
      selectedId: version.id,
    });
    setEditingId(null);
    setCompareId(null);
    setAttempted(false);
    setExportError('');
    setExportNotice('');
    setNotice(`已采用《${version.name}》，可试听、对比或导出 WAV。`);
  }

  function selectVersion(id: string) {
    const version = draft.versions.find((entry) => entry.id === id);
    if ((playingId !== null && playingId !== id) || (startingId !== null && startingId !== id)) {
      stopPlayback();
    }
    setDraft((previous) => ({ ...previous, selectedId: id }));
    if (compareId === id) setCompareId(null);
    setExportError('');
    setExportNotice('');
    setNotice(version ? `已选用《${displayName(version)}》。` : '');
  }

  function renameVersion(id: string, name: string) {
    setDraft((previous) => ({
      ...previous,
      versions: previous.versions.map((version) =>
        version.id === id ? { ...version, name: clipText(name, MAX_VERSION_NAME) } : version,
      ),
    }));
    setNotice('');
  }

  function beginEdit(version: MusicVersion) {
    if (playingId === version.id || startingId === version.id) stopPlayback();
    setDraft((previous) => ({ ...previous, brief: version.brief }));
    setEditingId(version.id);
    setBriefError('');
    setNotice(`正在编辑《${displayName(version)}》的简报。`);
  }

  function cancelEdit() {
    setEditingId(null);
    setBriefError('');
    setNotice('已退出版本编辑，左侧简报保持不变。');
  }

  function applyEdit() {
    if (!editingId) return;
    const version = draft.versions.find((entry) => entry.id === editingId);
    if (!version) {
      setEditingId(null);
      return;
    }
    const purpose = draft.brief.purpose.trim();
    if (!purpose) {
      setBriefError('请先填写用途，再更新版本。');
      return;
    }
    const brief = { ...draft.brief, purpose };
    if (playingId === version.id || startingId === version.id) stopPlayback();
    setDraft({
      ...draft,
      brief,
      versions: draft.versions.map((entry) =>
        entry.id === editingId ? { ...entry, brief } : entry,
      ),
      selectedId: editingId,
    });
    setEditingId(null);
    setBriefError('');
    setAttempted(false);
    setExportError('');
    setExportNotice('');
    setNotice(`已更新《${displayName({ ...version, brief })}》的旋律与编排。`);
  }

  function removeVersion(id: string) {
    const target = draft.versions.find((version) => version.id === id);
    const versions = draft.versions.filter((version) => version.id !== id);
    const selectedId = draft.selectedId === id ? (versions[0]?.id ?? null) : draft.selectedId;
    if (playingId === id || startingId === id) stopPlayback();
    setDraft({ ...draft, versions, selectedId });
    if (editingId === id) setEditingId(null);
    if (compareId === id) setCompareId(null);
    setExportError('');
    setExportNotice('');
    setNotice(target ? `已删除《${displayName(target)}》。` : '已删除版本。');
  }

  function toggleCompare() {
    if (!selected) return;
    if (compareId) {
      setCompareId(null);
      return;
    }
    const other = draft.versions.find((version) => version.id !== selected.id);
    if (other) setCompareId(other.id);
  }

  async function exportTrack(version: MusicVersion, composition: Composition) {
    setExportError('');
    setExportNotice('');
    setExporting(true);
    try {
      const blob = await renderWav(composition);
      saveBlobDownload(blob, wavFileName(version.brief, version.name));
      setExportNotice(`已导出《${displayName(version)}》的 PCM WAV 音频。`);
    } catch (error) {
      setExportError(audioMessage(error));
    } finally {
      setExporting(false);
    }
  }

  function submit() {
    setAttempted(true);
    setBriefError('');
    const result = reviewMusicProject(draft);
    if (!result.project) return;
    setDraft(result.project);
    setNotice('');
    void state.save(result.project);
  }

  async function reloadVersion() {
    const loaded = await state.reload();
    setReloaded(loaded !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    stopPlayback();
    setDraft(state.data);
    setOptions([]);
    setEditingId(null);
    setCompareId(null);
    setAttempted(false);
    setReloaded(false);
    setExportError('');
    setExportNotice('');
    setNotice('已采用服务器上保存的方案。');
  }

  const saveStatus =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : currentSaved
          ? hasContent
            ? '方案已保存'
            : '尚未保存方案'
          : '有未保存的编辑';

  return (
    <>
      <header className="music-header">
        <div className="music-brand">
          <span className="music-brand-mark">
            <Music size={22} aria-hidden="true" />
          </span>
          <div>
            <h1>AI 音乐生成</h1>
            <p role="status">{saveStatus}</p>
          </div>
        </div>
        <div className="music-header-actions">
          <button
            type="button"
            className="music-save"
            disabled={busy || needsReload || currentSaved || !hasContent}
            onClick={submit}
          >
            <Save size={15} aria-hidden="true" /> 保存方案
          </button>
        </div>
      </header>

      {(state.error || reloaded || playError || playNotice) && (
        <div className="music-feedback">
          {state.error && (
            <div role="alert" className="music-alert">
              <p>{state.error.message}</p>
              {needsReload && (
                <button type="button" disabled={busy} onClick={() => void reloadVersion()}>
                  <RotateCcw size={14} aria-hidden="true" /> 重新加载版本
                </button>
              )}
            </div>
          )}
          {reloaded && (
            <div className="music-notice">
              <p role="status">已加载最新版本，当前编辑已保留。</p>
              <button type="button" onClick={adoptSaved}>
                采用已保存方案
              </button>
            </div>
          )}
          {playError && (
            <div role="alert" className="music-alert">
              <p>{playError.message}</p>
              <button type="button" onClick={() => void playBrief(playError.id, playError.brief)}>
                <Play size={14} aria-hidden="true" /> 重试播放
              </button>
            </div>
          )}
          {playNotice && (
            <p role="status" className="music-notice">
              {playNotice}
            </p>
          )}
        </div>
      )}

      <div className="music-layout">
        <section className="music-brief" aria-labelledby="music-brief-title">
          <div className="music-section-heading">
            <h2 id="music-brief-title">创作简报</h2>
            <p>用途、情绪与编制决定旋律。音频在本地按算法生成，不模仿现有歌曲。</p>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (editingId) applyEdit();
              else generate();
            }}
          >
            <label className="music-purpose">
              <span>用途</span>
              <input
                value={draft.brief.purpose}
                maxLength={MAX_PURPOSE}
                placeholder="例如：产品发布短片开场"
                aria-invalid={attempted && !draft.brief.purpose.trim() ? true : undefined}
                aria-describedby={validationMessage ? validationId : undefined}
                onChange={(event) => patchBrief({ purpose: event.currentTarget.value })}
              />
            </label>

            <div className="music-field-row">
              <label>
                <span>情绪</span>
                <select
                  value={draft.brief.mood}
                  onChange={(event) => {
                    const mood = MOODS.find((entry) => entry.id === event.currentTarget.value);
                    if (mood) patchBrief({ mood: mood.id as MoodId });
                  }}
                >
                  {MOODS.map((mood) => (
                    <option key={mood.id} value={mood.id}>
                      {mood.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>编制</span>
                <select
                  value={draft.brief.arrangement}
                  onChange={(event) => {
                    const arrangement = ARRANGEMENTS.find(
                      (entry) => entry.id === event.currentTarget.value,
                    );
                    if (arrangement) {
                      patchBrief({ arrangement: arrangement.id as ArrangementId });
                    }
                  }}
                >
                  {ARRANGEMENTS.map((arrangement) => (
                    <option key={arrangement.id} value={arrangement.id}>
                      {arrangement.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="music-tempo">
              <span>
                速度 <output>{draft.brief.tempo} BPM</output>
              </span>
              <input
                type="range"
                min={MIN_TEMPO}
                max={MAX_TEMPO}
                step={1}
                value={draft.brief.tempo}
                onChange={(event) => patchBrief({ tempo: Number(event.currentTarget.value) })}
              />
            </label>

            <div className="music-field-row">
              <label>
                <span>调性</span>
                <select
                  value={draft.brief.key}
                  onChange={(event) => {
                    const key = KEYS.find((entry) => entry.id === event.currentTarget.value);
                    if (key) patchBrief({ key: key.id as KeyId });
                  }}
                >
                  {KEYS.map((key) => (
                    <option key={key.id} value={key.id}>
                      {key.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>时长</span>
                <select
                  value={String(draft.brief.durationSec)}
                  onChange={(event) => {
                    const duration = DURATIONS.find(
                      (entry) => String(entry) === event.currentTarget.value,
                    );
                    if (duration) patchBrief({ durationSec: duration });
                  }}
                >
                  {DURATIONS.map((duration) => (
                    <option key={duration} value={String(duration)}>
                      {duration} 秒
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {editing && (
              <div className="music-editing">
                <p role="status">正在编辑《{displayName(editing)}》</p>
                <button type="button" onClick={cancelEdit}>
                  取消编辑
                </button>
              </div>
            )}

            <div className="music-brief-actions">
              <button type="submit" className="music-primary">
                {editingId ? (
                  <Check size={15} aria-hidden="true" />
                ) : (
                  <Music size={15} aria-hidden="true" />
                )}
                {editingId ? '更新版本' : '生成 3 个选项'}
              </button>
              <button type="button" onClick={reroll}>
                <RefreshCw size={15} aria-hidden="true" /> 换一批种子
              </button>
            </div>

            {validationMessage && (
              <p role="alert" className="music-field-error" id={validationId}>
                {validationMessage}
              </p>
            )}

            <p className="music-seed">变体种子 {draft.brief.seed} · 同一简报与种子会得到相同旋律</p>
            <p className="music-hint">
              {moodProfile(draft.brief.mood).hint}；
              {arrangementProfile(draft.brief.arrangement).hint}。
            </p>
          </form>
        </section>

        <div className="music-workspace">
          {options.length > 0 && (
            <section className="music-candidates" aria-labelledby="music-options-title">
              <div className="music-section-heading">
                <h2 id="music-options-title">候选选项</h2>
                <p>先试听再采用。采用后仍保留在这里，方便继续挑选或组成对比版本。</p>
              </div>
              <div className="music-option-grid">
                {options.map((option) => {
                  const id = `option:${option.key}`;
                  const adopted = adoptedSeeds.has(option.brief.seed);
                  return (
                    <article className="music-option" key={option.key}>
                      <div className="music-option-head">
                        <h3>{option.name}</h3>
                        <p>
                          {moodProfile(option.brief.mood).name} ·{' '}
                          {arrangementProfile(option.brief.arrangement).name}
                        </p>
                      </div>
                      <PianoRoll
                        composition={option.composition}
                        label={option.name}
                        progress={playingId === id ? playProgress : undefined}
                      />
                      <dl className="music-option-specs">
                        <div>
                          <dt>速度</dt>
                          <dd>{option.brief.tempo} BPM</dd>
                        </div>
                        <div>
                          <dt>调性</dt>
                          <dd>{keyProfile(option.brief.key).name}</dd>
                        </div>
                        <div>
                          <dt>时长</dt>
                          <dd>{option.brief.durationSec} 秒</dd>
                        </div>
                      </dl>
                      <div className="music-option-actions">
                        <TransportButton
                          label={`选项 ${option.name.slice(-1)}`}
                          playing={playingId === id}
                          starting={startingId === id}
                          onPlay={() => void playBrief(id, option.brief)}
                          onStop={() => stopPlayback('试听已停止。')}
                        />
                        <button
                          type="button"
                          disabled={adopted || draft.versions.length >= MAX_VERSIONS}
                          aria-label={adopted ? `已采用 ${option.name}` : `采用 ${option.name}`}
                          onClick={() => adoptOption(option)}
                        >
                          {adopted ? (
                            <Check size={15} aria-hidden="true" />
                          ) : (
                            <Plus size={15} aria-hidden="true" />
                          )}
                          {adopted ? '已采用' : '采用'}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
              {draft.versions.length >= MAX_VERSIONS && (
                <p className="music-hint">版本已达 {MAX_VERSIONS} 个上限，删除一个后可继续采用。</p>
              )}
            </section>
          )}

          {options.length === 0 && draft.versions.length === 0 && (
            <section className="music-empty-start" aria-labelledby="music-empty-title">
              <Music size={30} aria-hidden="true" />
              <h2 id="music-empty-title">
                {draft.brief.purpose.trim() ? '简报已就绪' : '从创作简报开始'}
              </h2>
              <p>
                {draft.brief.purpose.trim()
                  ? '生成 3 个本地原创变奏，试听后采用为版本。'
                  : '填写用途、情绪与编制，生成 3 个本地原创变奏。'}
              </p>
              <ol>
                <li>在左侧填写简报并生成候选</li>
                <li>试听后采用一个版本，成为当前方案</li>
                <li>对比不同版本，保存方案并导出 PCM WAV</li>
              </ol>
            </section>
          )}

          {selected && selectedComposition && (
            <section className="music-current" aria-labelledby="music-current-title">
              <div className="music-section-heading">
                <h2 id="music-current-title">当前方案</h2>
                <p>选用的版本会随方案一起保存，导出时按当前版本重新离线渲染。</p>
              </div>
              <div className="music-current-body">
                <div className="music-current-head">
                  <h3>{displayName(selected)}</h3>
                  <p>{selected.brief.purpose}</p>
                </div>
                <PianoRoll
                  composition={selectedComposition}
                  label={displayName(selected)}
                  progress={playingId === selected.id ? playProgress : undefined}
                />
                <dl className="music-specs">
                  <div>
                    <dt>情绪</dt>
                    <dd>{moodProfile(selected.brief.mood).name}</dd>
                  </div>
                  <div>
                    <dt>编制</dt>
                    <dd>{arrangementProfile(selected.brief.arrangement).name}</dd>
                  </div>
                  <div>
                    <dt>速度</dt>
                    <dd>{selected.brief.tempo} BPM</dd>
                  </div>
                  <div>
                    <dt>调性</dt>
                    <dd>{keyProfile(selected.brief.key).name}</dd>
                  </div>
                  <div>
                    <dt>时长</dt>
                    <dd>{selected.brief.durationSec} 秒</dd>
                  </div>
                  <div>
                    <dt>音符</dt>
                    <dd>{selectedComposition.notes.length} 个</dd>
                  </div>
                </dl>
                <div className="music-current-actions">
                  <TransportButton
                    label="当前方案"
                    playing={playingId === selected.id}
                    starting={startingId === selected.id}
                    onPlay={() => void playBrief(selected.id, selected.brief)}
                    onStop={() => stopPlayback('播放已停止。')}
                  />
                  <button
                    type="button"
                    className="music-primary"
                    disabled={exporting}
                    onClick={() => void exportTrack(selected, selectedComposition)}
                  >
                    <Download size={15} aria-hidden="true" />
                    {exporting ? '正在渲染…' : '导出 WAV'}
                  </button>
                  <button
                    type="button"
                    aria-pressed={!!comparison}
                    disabled={draft.versions.length < 2}
                    onClick={toggleCompare}
                  >
                    <ArrowLeftRight size={15} aria-hidden="true" />
                    {comparison ? '结束对比' : '对比版本'}
                  </button>
                </div>
                {exportError && (
                  <div role="alert" className="music-alert">
                    <p>{exportError}</p>
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={() => void exportTrack(selected, selectedComposition)}
                    >
                      重新导出
                    </button>
                  </div>
                )}
                {exportNotice && (
                  <p role="status" className="music-notice">
                    {exportNotice}
                  </p>
                )}
                <p className="music-hint">
                  导出文件为 44.1 kHz、16 位 PCM WAV，由浏览器离线渲染真实音频。
                </p>
              </div>
            </section>
          )}

          {selected && comparison && selectedComposition && comparisonComposition && (
            <section className="music-compare" aria-labelledby="music-compare-title">
              <div className="music-section-heading music-compare-heading">
                <h2 id="music-compare-title">版本对比</h2>
                <button type="button" onClick={() => setCompareId(null)}>
                  结束对比
                </button>
              </div>
              <div className="music-compare-grid">
                {[
                  { slot: 'A', version: selected, composition: selectedComposition },
                  { slot: 'B', version: comparison, composition: comparisonComposition },
                ].map(({ slot, version, composition }) => (
                  <div className="music-compare-card" key={`${slot}-${version.id}`}>
                    <div className="music-compare-card-head">
                      <span aria-hidden="true">{slot}</span>
                      <h3>{displayName(version)}</h3>
                    </div>
                    <PianoRoll
                      composition={composition}
                      label={`${slot} ${displayName(version)}`}
                      progress={playingId === version.id ? playProgress : undefined}
                    />
                    <p className="music-compare-meta">
                      {moodProfile(version.brief.mood).name} ·{' '}
                      {arrangementProfile(version.brief.arrangement).name} ·{' '}
                      {composition.notes.length} 个音符
                    </p>
                    <TransportButton
                      label={`对比版本 ${slot}`}
                      playing={playingId === version.id}
                      starting={startingId === version.id}
                      onPlay={() => void playBrief(version.id, version.brief)}
                      onStop={() => stopPlayback('试听已停止。')}
                    />
                  </div>
                ))}
              </div>
              <div className="music-compare-table-wrap">
                <table className="music-compare-table">
                  <caption>两个版本的简报差异</caption>
                  <thead>
                    <tr>
                      <th scope="col">项目</th>
                      <th scope="col">A</th>
                      <th scope="col">B</th>
                      <th scope="col">差异</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compareBriefs(selected.brief, comparison.brief).map((row) => (
                      <tr key={row.label} data-different={row.different ? '' : undefined}>
                        <th scope="row">{row.label}</th>
                        <td>{row.left}</td>
                        <td>{row.right}</td>
                        <td>{row.different ? '不同' : '相同'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {draft.versions.length > 0 && (
            <section className="music-versions" aria-labelledby="music-versions-title">
              <div className="music-section-heading">
                <h2 id="music-versions-title">
                  版本与编排{' '}
                  <span>
                    {draft.versions.length} / {MAX_VERSIONS}
                  </span>
                </h2>
                <p>选择当前方案、重命名、编辑简报，或勾选两个版本进行对比。</p>
              </div>
              <ol className="music-version-list">
                {draft.versions.map((version, index) => {
                  const active = draft.selectedId === version.id;
                  const comparing = compareId === version.id;
                  return (
                    <li
                      key={version.id}
                      className="music-version"
                      data-selected={active ? '' : undefined}
                      data-compared={comparing ? '' : undefined}
                    >
                      <div className="music-version-top">
                        <label className="music-version-radio">
                          <input
                            type="radio"
                            name="music-current-version"
                            checked={active}
                            aria-label={`选用版本 ${index + 1}`}
                            onChange={() => selectVersion(version.id)}
                          />
                          <span>{active ? '当前方案' : '设为当前'}</span>
                        </label>
                        <span className="music-version-time">
                          {version.brief.durationSec} 秒 · {version.brief.tempo} BPM
                        </span>
                      </div>
                      <label className="music-version-name">
                        <span>版本名称</span>
                        <input
                          value={version.name}
                          maxLength={MAX_VERSION_NAME}
                          aria-label={`版本 ${index + 1} 名称`}
                          aria-invalid={attempted && !version.name.trim() ? true : undefined}
                          aria-describedby={
                            attempted && !version.name.trim() ? validationId : undefined
                          }
                          onChange={(event) => renameVersion(version.id, event.currentTarget.value)}
                        />
                      </label>
                      <p className="music-version-meta">
                        {moodProfile(version.brief.mood).name} ·{' '}
                        {keyProfile(version.brief.key).name} ·{' '}
                        {arrangementProfile(version.brief.arrangement).name}
                      </p>
                      <div className="music-version-actions">
                        <TransportButton
                          label={`版本 ${index + 1}`}
                          playing={playingId === version.id}
                          starting={startingId === version.id}
                          onPlay={() => void playBrief(version.id, version.brief)}
                          onStop={() => stopPlayback('试听已停止。')}
                        />
                        <button
                          type="button"
                          aria-pressed={comparing}
                          aria-label={`对比版本 ${index + 1}`}
                          disabled={active || draft.versions.length < 2}
                          onClick={() => setCompareId(comparing ? null : version.id)}
                        >
                          <ArrowLeftRight size={14} aria-hidden="true" /> 对比
                        </button>
                        <button
                          type="button"
                          aria-label={`编辑版本 ${index + 1}`}
                          onClick={() => beginEdit(version)}
                        >
                          <Pencil size={14} aria-hidden="true" /> 编辑
                        </button>
                        <button
                          type="button"
                          aria-label={`删除版本 ${index + 1}`}
                          onClick={() => removeVersion(version.id)}
                        >
                          <Trash2 size={14} aria-hidden="true" /> 删除
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}

          {notice && (
            <p role="status" className="music-footer-notice">
              {notice}
            </p>
          )}
        </div>
      </div>
    </>
  );
}

function TransportButton({
  label,
  playing,
  starting,
  onPlay,
  onStop,
}: {
  label: string;
  playing: boolean;
  starting: boolean;
  onPlay: () => void;
  onStop: () => void;
}) {
  const active = playing || starting;
  return (
    <button
      type="button"
      className="music-transport"
      aria-label={starting ? `取消${label}` : playing ? `停止${label}` : `试听${label}`}
      aria-pressed={active}
      onClick={active ? onStop : onPlay}
    >
      {active ? (
        <Square size={14} fill="currentColor" aria-hidden="true" />
      ) : (
        <Play size={14} fill="currentColor" aria-hidden="true" />
      )}
      {starting ? '取消启动' : playing ? '停止试听' : '试听'}
    </button>
  );
}

function PianoRoll({
  composition,
  label,
  progress,
}: {
  composition: Composition;
  label: string;
  progress?: number;
}) {
  const notes = useMemo(() => sampleNotes(composition.notes), [composition]);
  const pitches = notes.map((note) => note.midi);
  const low = Math.min(60, ...pitches);
  const high = Math.max(72, ...pitches);
  const range = Math.max(12, high - low);
  return (
    <div
      className="music-roll"
      role="img"
      aria-label={`${label}，${composition.durationSec} 秒，${composition.notes.length} 个音符`}
    >
      <div className="music-roll-notes" aria-hidden="true">
        {notes.map((note, index) => (
          <span
            key={index}
            data-role={note.role}
            style={{
              left: `${(note.start / composition.durationSec) * 100}%`,
              width: `${Math.max(0.4, (note.duration / composition.durationSec) * 100)}%`,
              top: `${6 + ((high - note.midi) / range) * 84}%`,
            }}
          />
        ))}
        {progress !== undefined && (
          <span
            className="music-roll-head"
            style={{ left: `${Math.min(100, Math.max(0, progress * 100))}%` }}
          />
        )}
      </div>
      <span className="music-roll-duration" aria-hidden="true">
        {composition.durationSec}s
      </span>
    </div>
  );
}
