import { Lightbulb, RotateCcw, Save, Sprout, Volume2, VolumeX } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useOfficialAppState } from '../useOfficialAppState';
import { matchThreeAppId } from './manifest';
import {
  applyMove,
  BOARD_SIZE,
  createGame,
  decodeMatchThree,
  findAvailableMove,
  isAdjacent,
  randomSeed,
  remainingMoves,
  serializeMatchThree,
  type MatchThreeState,
} from './matchThree';
import { PeaArt, peaName } from './PeaArt';
import { playSound } from './sound';
import './match-three.css';

type MatchThreeStore = ReturnType<typeof useOfficialAppState<MatchThreeState>>;

function cellName(index: number) {
  return `第 ${Math.floor(index / BOARD_SIZE) + 1} 行第 ${(index % BOARD_SIZE) + 1} 列`;
}

export default function App() {
  const state = useOfficialAppState(matchThreeAppId, decodeMatchThree);
  return (
    <div className="pea-app">
      {state.data && state.scopeKey !== null ? (
        <PeaGame key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="pea-start">
          <Sprout size={30} aria-hidden="true" />
          <h1>豌豆消消乐</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载存档
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable'
                ? '当前账号无法访问消消乐存档。'
                : '正在读取豌豆棋盘…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function PeaGame({ initial, state }: { initial: MatchThreeState; state: MatchThreeStore }) {
  const [game, setGame] = useState(initial);
  const [selected, setSelected] = useState<number | null>(null);
  const [focused, setFocused] = useState(0);
  const [hint, setHint] = useState<[number, number] | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const [audioNote, setAudioNote] = useState('');
  const [message, setMessage] = useState('选择两颗相邻的豌豆交换，三颗或以上连线即可消除。');
  const cellRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const boardTitleId = useId();
  const outcomeTitleId = useId();
  const scoresTitleId = useId();
  const rulesTitleId = useId();
  const instructionsId = useId();

  const saved = state.data ? serializeMatchThree(game) === serializeMatchThree(state.data) : false;
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const finished = game.status !== 'playing';
  const remaining = remainingMoves(game);
  const progress = Math.min(100, Math.round((game.score / game.goal) * 100));
  const statusText = busy
    ? state.status === 'saving'
      ? '正在保存…'
      : '正在加载…'
    : state.status === 'conflict'
      ? '存档冲突，请重新加载'
      : saved
        ? finished
          ? '本局成绩已保存'
          : '进度已保存'
        : '有未保存的进度';

  function choose(index: number) {
    if (finished) {
      setMessage('本局已经结束，请重新开始。');
      return;
    }
    setHint(null);
    if (selected === null) {
      setSelected(index);
      setFocused(index);
      setMessage(
        `已选择${cellName(index)}的${peaName(game.board[index] ?? 0)}，再选一颗相邻豌豆。`,
      );
      if (game.sound) playSound('select');
      return;
    }
    if (selected === index) {
      setSelected(null);
      setMessage('已取消选择。');
      return;
    }
    if (!isAdjacent(selected, index)) {
      setSelected(index);
      setFocused(index);
      setMessage('只能交换上下左右相邻的两颗豌豆，已改选新的豌豆。');
      return;
    }
    swap(selected, index);
  }

  function swap(first: number, second: number) {
    const result = applyMove(game, first, second, new Date().toISOString());
    setSelected(null);
    setHint(null);
    setFocused(second);
    if (!result.ok) {
      setMessage(result.message);
      if (game.sound) playSound('invalid');
      return;
    }
    setGame(result.state);
    const parts = [`消除 ${result.cleared} 颗豌豆，获得 ${result.gained} 分。`];
    if (result.cascades > 1) parts.push(`连锁 ${result.cascades} 次。`);
    if (result.reshuffled) parts.push('没有可用交换，棋盘已自动重排。');
    if (result.state.status === 'won') parts.push('目标达成！保存成绩可进入最高分榜。');
    else if (result.state.status === 'lost') parts.push('步数已用尽，保存成绩后可重新挑战。');
    setMessage(parts.join(''));
    if (game.sound) playSound(result.state.status === 'won' ? 'win' : 'match');
  }

  function handleCellKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const row = Math.floor(index / BOARD_SIZE);
    const col = index % BOARD_SIZE;
    let nextRow = row;
    let nextCol = col;
    switch (event.key) {
      case 'ArrowLeft':
        nextCol = Math.max(0, col - 1);
        break;
      case 'ArrowRight':
        nextCol = Math.min(BOARD_SIZE - 1, col + 1);
        break;
      case 'ArrowUp':
        nextRow = Math.max(0, row - 1);
        break;
      case 'ArrowDown':
        nextRow = Math.min(BOARD_SIZE - 1, row + 1);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        choose(index);
        return;
      case 'Escape':
        setSelected(null);
        setMessage('已取消选择。');
        return;
      default:
        return;
    }
    event.preventDefault();
    const next = nextRow * BOARD_SIZE + nextCol;
    if (next !== index) {
      setFocused(next);
      cellRefs.current[next]?.focus();
    }
  }

  function showHint() {
    if (finished) {
      setMessage('本局已经结束，请重新开始。');
      return;
    }
    const move = findAvailableMove(game.board);
    if (!move) {
      setMessage('当前没有可用交换，请重新开始。');
      return;
    }
    setHint(move);
    setSelected(null);
    setFocused(move[0]);
    cellRefs.current[move[0]]?.focus();
    setMessage(`提示：试试交换${cellName(move[0])}与${cellName(move[1])}的豌豆。`);
  }

  function toggleSound() {
    if (game.sound) {
      setGame({ ...game, sound: false });
      setAudioNote('');
      setMessage('音效已关闭。');
      return;
    }
    if (!playSound('select')) {
      setAudioNote('当前浏览器无法播放音效，音效保持关闭。');
      return;
    }
    setGame({ ...game, sound: true });
    setAudioNote('');
    setMessage('音效已开启。');
  }

  function saveGame() {
    try {
      const payload = decodeMatchThree({ ...game });
      void state.save(payload);
    } catch {
      setMessage('当前进度未通过校验，未保存。');
    }
  }

  function restart() {
    const next = createGame(randomSeed(), { sound: game.sound, bestScores: game.bestScores });
    setGame(next);
    setSelected(null);
    setFocused(0);
    setHint(null);
    setConfirmRestart(false);
    setReloaded(false);
    setMessage(`新对局已开始，目标 ${next.goal} 分，共 ${next.moveLimit} 步。`);
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    setGame(state.data);
    setSelected(null);
    setFocused(0);
    setHint(null);
    setConfirmRestart(false);
    setReloaded(false);
    setMessage('已采用最新存档，可以继续对局。');
  }

  return (
    <>
      <header className="pea-toolbar">
        <div className="pea-brand">
          <span className="pea-brand-mark">
            <Sprout size={25} aria-hidden="true" />
          </span>
          <div>
            <h1>豌豆消消乐</h1>
            <p role="status">{statusText}</p>
          </div>
        </div>
        <div className="pea-actions">
          <button
            type="button"
            className="pea-ghost"
            aria-pressed={game.sound}
            onClick={toggleSound}
          >
            {game.sound ? (
              <Volume2 size={15} aria-hidden="true" />
            ) : (
              <VolumeX size={15} aria-hidden="true" />
            )}
            音效
          </button>
          <button
            type="button"
            className="pea-ghost"
            onClick={() => setConfirmRestart(true)}
            disabled={busy}
          >
            <RotateCcw size={15} aria-hidden="true" /> 重新开始
          </button>
          <button
            type="button"
            className="pea-save"
            onClick={saveGame}
            disabled={busy || needsReload || saved}
          >
            <Save size={15} aria-hidden="true" /> {finished ? '保存成绩' : '保存进度'}
          </button>
        </div>
      </header>

      <div className="pea-layout">
        <section className="pea-play" aria-labelledby={boardTitleId}>
          {confirmRestart && (
            <div className="pea-confirm" role="group" aria-label="确认重新开始">
              <p>重新开始会放弃当前未保存的进度。</p>
              <button type="button" onClick={restart}>
                确认重开
              </button>
              <button type="button" onClick={() => setConfirmRestart(false)}>
                继续当前对局
              </button>
            </div>
          )}
          {state.error && (
            <div role="alert" className="pea-alert">
              <p>{state.error.message}</p>
              {needsReload && (
                <button type="button" onClick={() => void reloadVersion()}>
                  <RotateCcw size={15} aria-hidden="true" /> 重新加载存档
                </button>
              )}
            </div>
          )}
          {reloaded && (
            <div className="pea-reloaded">
              <p role="status">已加载最新存档，当前对局未改变。</p>
              <button type="button" onClick={adoptSaved} disabled={!state.data}>
                采用最新存档
              </button>
            </div>
          )}

          <div className="pea-play-heading">
            <div>
              <h2 id={boardTitleId}>对局棋盘</h2>
              <p>
                目标 {game.goal} 分 · 最多 {game.moveLimit} 步
              </p>
            </div>
            <span className={`pea-state pea-state-${game.status}`}>
              {game.status === 'playing' ? '进行中' : game.status === 'won' ? '已达标' : '已结束'}
            </span>
          </div>

          <dl className="pea-hud">
            <div>
              <dt>当前得分</dt>
              <dd data-testid="pea-score">{game.score}</dd>
            </div>
            <div>
              <dt>目标</dt>
              <dd data-testid="pea-goal">{game.goal}</dd>
            </div>
            <div>
              <dt>剩余步数</dt>
              <dd data-testid="pea-moves">{remaining}</dd>
            </div>
          </dl>
          <div
            className="pea-progress"
            role="progressbar"
            aria-label="目标进度"
            aria-valuemin={0}
            aria-valuemax={game.goal}
            aria-valuenow={Math.min(game.score, game.goal)}
          >
            <span style={{ width: `${progress}%` }} />
          </div>

          <div className="pea-board-frame">
            <div
              className="pea-board"
              role="grid"
              aria-label={`豌豆棋盘，${BOARD_SIZE} 行 ${BOARD_SIZE} 列`}
              aria-describedby={instructionsId}
            >
              {Array.from({ length: BOARD_SIZE }, (_, row) => (
                <div className="pea-row" role="row" key={row}>
                  {Array.from({ length: BOARD_SIZE }, (_, col) => {
                    const index = row * BOARD_SIZE + col;
                    const value = game.board[index] ?? 0;
                    const isSelected = selected === index;
                    const isHint = hint?.includes(index) ?? false;
                    return (
                      <div
                        key={col}
                        role="gridcell"
                        className={
                          'pea-cell' +
                          (isSelected ? ' is-selected' : '') +
                          (isHint ? ' is-hint' : '')
                        }
                        data-pea={value}
                        aria-selected={isSelected}
                      >
                        <button
                          ref={(element) => {
                            cellRefs.current[index] = element;
                          }}
                          type="button"
                          className="pea-tile"
                          tabIndex={focused === index ? 0 : -1}
                          aria-label={`${cellName(index)}，${peaName(value)}`}
                          aria-pressed={isSelected}
                          onClick={() => choose(index)}
                          onFocus={() => setFocused(index)}
                          onKeyDown={(event) => handleCellKeyDown(event, index)}
                        >
                          <PeaArt type={value} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>

          <div className="pea-controls">
            <button type="button" onClick={showHint} disabled={finished || busy}>
              <Lightbulb size={15} aria-hidden="true" /> 提示
            </button>
            <p id={instructionsId}>
              点选一颗豌豆，再点相邻的豌豆交换。键盘可用方向键移动焦点、回车选择或交换、Esc
              取消选择。
            </p>
          </div>
          <p className="pea-message" role="status" aria-live="polite">
            {message}
          </p>
          {audioNote && (
            <p className="pea-note" role="status">
              {audioNote}
            </p>
          )}
        </section>

        <aside className="pea-side">
          {finished && (
            <section
              className={`pea-outcome pea-outcome-${game.status}`}
              aria-labelledby={outcomeTitleId}
            >
              <h2 id={outcomeTitleId}>{game.status === 'won' ? '目标达成' : '步数用尽'}</h2>
              <p>
                {game.status === 'won'
                  ? `你在 ${game.movesUsed} 步内得到 ${game.score} 分。`
                  : `本局得到 ${game.score} 分，目标 ${game.goal} 分。`}
              </p>
              <p>保存成绩后，本局会进入最高分榜。</p>
              <button type="button" onClick={restart}>
                再来一局
              </button>
            </section>
          )}

          <section className="pea-scores" aria-labelledby={scoresTitleId}>
            <h2 id={scoresTitleId}>最高分</h2>
            {game.bestScores.length ? (
              <ol aria-label="最高分记录">
                {game.bestScores.map((entry, index) => (
                  <li key={entry.runId}>
                    <span className="pea-rank">{index + 1}</span>
                    <span className="pea-score-value">
                      {entry.score}
                      <small> 分</small>
                    </span>
                    <span className="pea-score-meta">
                      {entry.won ? '达成目标' : '未达成'} · {entry.movesUsed} 步
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="pea-empty">还没有完成的成绩。完成一局后，这里会记录前五名。</p>
            )}
          </section>

          <section className="pea-rules" aria-labelledby={rulesTitleId}>
            <h2 id={rulesTitleId}>玩法</h2>
            <p>
              交换上下左右相邻的两颗豌豆，让三颗或以上同种豌豆连成一线。每次有效交换消耗一步，连锁消除会额外加分。
            </p>
            <p>
              在 {game.moveLimit} 步内达到 {game.goal} 分即达成目标；步数用尽仍未达标则本局结束。
            </p>
          </section>
        </aside>
      </div>
    </>
  );
}
