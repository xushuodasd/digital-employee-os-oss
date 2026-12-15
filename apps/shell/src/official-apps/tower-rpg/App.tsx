import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Castle,
  Crown,
  DoorClosed,
  FlaskConical,
  Footprints,
  Heart,
  KeyRound,
  RotateCcw,
  Route,
  Shield,
  Skull,
  Sparkles,
  Swords,
  X,
} from 'lucide-react';
import { useId, useState, type KeyboardEvent } from 'react';
import { useOfficialAppState } from '../useOfficialAppState';
import { towerAppId } from './manifest';
import {
  attemptMove,
  decodeSave,
  drinkPotion,
  FLOORS,
  floorAt,
  floorFoes,
  planRoute,
  POTION_HEAL,
  startRun,
  tileDescription,
  tileKey,
  tileKindAt,
  type BattleReport,
  type Direction,
  type FloorDef,
  type FloorFoe,
  type GameSave,
  type MoveOutcome,
  type RoutePlan,
  type TileKind,
} from './tower';
import './tower-rpg.css';

type TowerState = ReturnType<typeof useOfficialAppState<GameSave>>;
type FatalPrompt = Extract<MoveOutcome, { kind: 'confirm-fatal' }>;

const directionGlyph: Record<Direction, string> = {
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
};

const keyMap: Record<string, Direction | undefined> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

export default function App() {
  const state = useOfficialAppState(towerAppId, decodeSave);
  return (
    <div className="tower-app">
      {state.data && state.scopeKey !== null ? (
        <TowerGame key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <Fallback state={state} />
      )}
    </div>
  );
}

function Fallback({ state }: { state: TowerState }) {
  return (
    <section className="tower-fallback">
      <Castle size={34} aria-hidden="true" />
      <h1>魔塔题材游戏</h1>
      {state.error ? (
        <>
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </>
      ) : (
        <p role="status">
          {state.status === 'unavailable' ? '当前账号无法访问塔内存档。' : '正在读取塔内存档…'}
        </p>
      )}
    </section>
  );
}

function TowerGame({ initial, state }: { initial: GameSave; state: TowerState }) {
  const [game, setGame] = useState(initial);
  const [notice, setNotice] = useState('');
  const [battle, setBattle] = useState<BattleReport | null>(null);
  const [fatal, setFatal] = useState<FatalPrompt | null>(null);
  const [plan, setPlan] = useState<RoutePlan | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [localError, setLocalError] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const floor = floorAt(game.floor);
  const foes = floorFoes(game);
  const saving = state.status === 'saving';
  const conflicted = state.status === 'conflict';
  const saveFailed = state.error?.phase === 'save' && state.error?.kind === 'request';
  const controlsLocked = fatal !== null || restarting || conflicted;
  const dirty = JSON.stringify(game) !== JSON.stringify(state.data);
  const statusText = saving
    ? '正在保存…'
    : conflicted
      ? '存档版本冲突'
      : saveFailed
        ? '保存失败，进度保留在此页'
        : dirty
          ? '有未保存的进度'
          : state.revision !== null && state.revision > 0
            ? game.status === 'won'
              ? '通关结果已保存'
              : game.status === 'lost'
                ? '本次结果已保存'
                : '进度已保存'
            : '尚未保存';

  function persist(next: GameSave) {
    try {
      // Validate the complete payload with the same decoder used for stored data.
      const checked = decodeSave(next as unknown as Record<string, unknown>);
      setLocalError('');
      void state.save(checked);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '存档校验失败，未发送。');
    }
  }

  function resolveMove(direction: Direction, allowFatal: boolean) {
    const outcome = attemptMove(game, direction, allowFatal);
    if (outcome.kind === 'blocked') {
      setNotice(outcome.message);
      return;
    }
    if (outcome.kind === 'confirm-fatal') {
      setFatal(outcome);
      setNotice(`前方是${outcome.enemy.name}，预计损失 ${outcome.preview.damage} 点生命。`);
      return;
    }
    setFatal(null);
    setPlan(null);
    setBattle(outcome.battle);
    setNotice(outcome.message);
    setGame(outcome.game);
    setReloaded(false);
    persist(outcome.game);
  }

  function move(direction: Direction) {
    if (game.status !== 'playing' || controlsLocked) return;
    resolveMove(direction, false);
  }

  function confirmFight() {
    if (!fatal) return;
    const direction = fatal.direction;
    setFatal(null);
    resolveMove(direction, true);
  }

  function cancelFight() {
    setFatal(null);
    setNotice('已取消这场战斗。');
  }

  function drink() {
    if (game.status !== 'playing' || controlsLocked) return;
    const outcome = drinkPotion(game);
    if (outcome.kind === 'blocked') {
      setNotice(outcome.message);
      return;
    }
    setPlan(null);
    setGame(outcome.game);
    setNotice(`饮下药水，恢复 ${outcome.healed} 点生命。`);
    setReloaded(false);
    persist(outcome.game);
  }

  function begin() {
    const next = startRun(game);
    setGame(next);
    setBattle(null);
    setPlan(null);
    setFatal(null);
    setRestarting(false);
    setReloaded(false);
    setLocalError('');
    setNotice(`第 ${next.runs} 次爬塔开始，从第 1 层「${floorAt(0).name}」出发。`);
    persist(next);
  }

  function showPlan() {
    setPlan(planRoute(game));
  }

  async function adoptSaved() {
    const loaded = await state.reload();
    if (!loaded) return;
    setGame(loaded);
    setBattle(null);
    setPlan(null);
    setFatal(null);
    setReloaded(false);
    setNotice('已载入服务器上的最新进度。');
  }

  async function keepLocal() {
    const loaded = await state.reload();
    if (!loaded) return;
    setReloaded(true);
    setNotice('已保留本地进度，正在覆盖已保存版本。');
    persist(game);
  }

  function onBoardKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const direction = keyMap[event.key];
    if (!direction) return;
    event.preventDefault();
    move(direction);
  }

  const goal = goalText(game, foes);

  return (
    <>
      <header className="tower-header">
        <div className="tower-title">
          <span className="tower-title-mark" aria-hidden="true">
            <Castle size={22} />
          </span>
          <div>
            <h1>魔塔题材游戏</h1>
            <p>原创六层魔塔 · 本地存档</p>
          </div>
        </div>
        <div className="tower-header-actions">
          <span
            className={saveFailed || conflicted ? 'tower-status is-alert' : 'tower-status'}
            role="status"
          >
            {statusText}
          </span>
          {game.status === 'playing' && (
            <button
              type="button"
              onClick={() => setRestarting(true)}
              disabled={controlsLocked}
              aria-label="重新开始"
            >
              <RotateCcw size={15} aria-hidden="true" /> 重新开始
            </button>
          )}
        </div>
      </header>

      <div className="tower-body">
        {(saveFailed || localError) && (
          <div className="tower-alert" role="alert">
            <p>{localError || state.error?.message || '保存失败，请重试。'}</p>
            <p>本页进度仍然保留，可以继续操作后重试保存。</p>
            <div className="tower-alert-actions">
              <button type="button" onClick={() => persist(game)} disabled={saving}>
                <RotateCcw size={15} aria-hidden="true" /> 重试保存
              </button>
            </div>
          </div>
        )}

        {conflicted && (
          <div className="tower-alert tower-alert-conflict" role="alert">
            <p>{state.error?.message ?? '其他窗口已保存新版本，请先重新加载。'}</p>
            <p>本地进度仍保留。请选择要保留的版本。</p>
            <div className="tower-alert-actions">
              <button type="button" onClick={() => void adoptSaved()}>
                <RotateCcw size={15} aria-hidden="true" /> 载入已保存进度
              </button>
              <button type="button" className="tower-primary" onClick={() => void keepLocal()}>
                保留本地并覆盖
              </button>
            </div>
          </div>
        )}

        {reloaded && (
          <p className="tower-reloaded" role="status">
            已同步最新版本，本地进度仍保留。
          </p>
        )}

        {game.status === 'idle' ? (
          <StartScreen onStart={begin} />
        ) : game.status === 'playing' ? (
          <div className="tower-layout">
            <section className="tower-stage" aria-labelledby="tower-stage-title">
              <div className="tower-stage-head">
                <div>
                  <p className="tower-eyebrow">第 {game.floor + 1} 层</p>
                  <h2 id="tower-stage-title">{floor.name}</h2>
                </div>
                <p className="tower-goal">{goal}</p>
              </div>
              <p className="tower-floor-note">{floor.subtitle}</p>

              <div
                className="tower-board"
                role="group"
                tabIndex={0}
                aria-label={`第 ${game.floor + 1} 层棋盘。使用方向键或方向按钮移动。`}
                onKeyDown={onBoardKeyDown}
              >
                <div className="tower-grid" aria-hidden="true">
                  {floor.rows.map((row, y) =>
                    row.split('').map((_, x) => {
                      const isPlayer = game.x === x && game.y === y;
                      const kind: TileKind | 'player' = isPlayer
                        ? 'player'
                        : displayedKind(game, floor, x, y);
                      return (
                        <div
                          key={`${x}-${y}`}
                          className={`tower-cell tower-cell-${kind}`}
                          title={isPlayer ? '你所在的位置' : tileDescription(game, floor, x, y)}
                        >
                          <TileGlyph kind={kind} />
                        </div>
                      );
                    }),
                  )}
                </div>
              </div>

              <p className="tower-position">
                位置：第 {game.y + 1} 行第 {game.x + 1} 列 · 四周：上{' '}
                {tileDescription(game, floor, game.x, game.y - 1)}，右{' '}
                {tileDescription(game, floor, game.x + 1, game.y)}，下{' '}
                {tileDescription(game, floor, game.x, game.y + 1)}，左{' '}
                {tileDescription(game, floor, game.x - 1, game.y)}
              </p>

              <div className="tower-controls">
                <div className="tower-dpad" role="group" aria-label="移动方向">
                  <button
                    type="button"
                    className="tower-dpad-up"
                    aria-label="向上移动"
                    onClick={() => move('up')}
                    disabled={controlsLocked}
                  >
                    <ArrowUp size={20} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="tower-dpad-left"
                    aria-label="向左移动"
                    onClick={() => move('left')}
                    disabled={controlsLocked}
                  >
                    <ArrowLeft size={20} aria-hidden="true" />
                  </button>
                  <span className="tower-dpad-center" aria-hidden="true">
                    <Footprints size={18} />
                  </span>
                  <button
                    type="button"
                    className="tower-dpad-right"
                    aria-label="向右移动"
                    onClick={() => move('right')}
                    disabled={controlsLocked}
                  >
                    <ArrowRight size={20} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="tower-dpad-down"
                    aria-label="向下移动"
                    onClick={() => move('down')}
                    disabled={controlsLocked}
                  >
                    <ArrowDown size={20} aria-hidden="true" />
                  </button>
                </div>
                <div className="tower-controls-note">
                  <p>先点击棋盘，再用方向键移动；也可以直接按方向按钮。</p>
                  <p>敌人卡片会显示预计损失，路线推演会避开必败战斗。</p>
                </div>
              </div>

              {fatal && (
                <FatalDialog
                  prompt={fatal}
                  hp={game.hp}
                  onCancel={cancelFight}
                  onConfirm={confirmFight}
                />
              )}

              {restarting && (
                <RestartDialog onCancel={() => setRestarting(false)} onConfirm={begin} />
              )}

              {battle && <BattleReportView report={battle} onClose={() => setBattle(null)} />}

              <p className="tower-notice" role="status">
                {notice}
              </p>
            </section>

            <aside className="tower-sidebar">
              <section className="tower-panel" aria-labelledby="tower-vitals-title">
                <h2 id="tower-vitals-title">
                  <Heart size={14} aria-hidden="true" /> 生命与属性
                </h2>
                <div className="tower-vitals">
                  <div
                    className="tower-stat tower-stat-hp"
                    role="group"
                    aria-label={`生命 ${game.hp} / ${game.maxHp}`}
                  >
                    <span>生命</span>
                    <strong>
                      {game.hp} / {game.maxHp}
                    </strong>
                  </div>
                  <div
                    className="tower-hp-bar"
                    role="progressbar"
                    aria-label="生命比例"
                    aria-valuemin={0}
                    aria-valuemax={game.maxHp}
                    aria-valuenow={game.hp}
                  >
                    <div
                      className="tower-hp-fill"
                      style={{ width: `${Math.round((game.hp / game.maxHp) * 100)}%` }}
                    />
                  </div>
                  <div className="tower-stat" role="group" aria-label={`攻击 ${game.atk}`}>
                    <span>攻击</span>
                    <strong>{game.atk}</strong>
                  </div>
                  <div className="tower-stat" role="group" aria-label={`防御 ${game.def}`}>
                    <span>防御</span>
                    <strong>{game.def}</strong>
                  </div>
                  <div className="tower-stat" role="group" aria-label={`钥匙 ${game.keys}`}>
                    <span>
                      <KeyRound size={13} aria-hidden="true" /> 钥匙
                    </span>
                    <strong>{game.keys}</strong>
                  </div>
                  <div className="tower-stat" role="group" aria-label={`药水 ${game.potions}`}>
                    <span>
                      <FlaskConical size={13} aria-hidden="true" /> 药水
                    </span>
                    <strong>{game.potions}</strong>
                  </div>
                </div>
                <div className="tower-inventory">
                  <p>药水随时可用，恢复 {POTION_HEAL} 点生命。攻击与防御宝石永久生效。</p>
                  <button
                    type="button"
                    onClick={drink}
                    disabled={controlsLocked || game.potions < 1 || game.hp >= game.maxHp}
                  >
                    <FlaskConical size={15} aria-hidden="true" /> 使用药水
                  </button>
                </div>
              </section>

              <section className="tower-panel" aria-labelledby="tower-foes-title">
                <h2 id="tower-foes-title">
                  <Skull size={14} aria-hidden="true" /> 本层敌人
                </h2>
                {foes.length ? (
                  <ul className="tower-enemies">
                    {foes.map((foe) => (
                      <li
                        key={`${foe.x}-${foe.y}`}
                        className={
                          foe.preview.fatal ? 'tower-enemy tower-enemy-fatal' : 'tower-enemy'
                        }
                      >
                        <div className="tower-enemy-head">
                          <strong title={foe.enemy.note}>{foe.enemy.name}</strong>
                          {foe.boss && <span className="tower-enemy-tag">塔心守卫</span>}
                        </div>
                        <p className="tower-enemy-stats">
                          生命 {foe.enemy.hp} · 攻击 {foe.enemy.atk} · 防御 {foe.enemy.def}
                        </p>
                        <p className="tower-enemy-preview">
                          {foe.preview.damage === 0
                            ? '按当前属性可无伤击败'
                            : `预计 ${foe.preview.turns} 回合，损失 ${foe.preview.damage} 生命`}
                          {foe.preview.fatal && <strong className="tower-fatal"> · 致命</strong>}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="tower-muted">本层敌人已全部清除。</p>
                )}
              </section>

              <section className="tower-panel" aria-labelledby="tower-plan-title">
                <h2 id="tower-plan-title">
                  <Route size={14} aria-hidden="true" /> 路线推演
                </h2>
                <p className="tower-muted">
                  按当前生命、钥匙与属性，从当前位置推演一条预计损失最低的安全路线。推演不包含手动使用药水的恢复。
                </p>
                <button type="button" onClick={showPlan} disabled={controlsLocked}>
                  <Route size={15} aria-hidden="true" /> 推演到
                  {game.floor === FLOORS.length - 1 ? '星辉之台' : '楼梯'}
                </button>
                {plan &&
                  (plan.ok ? (
                    <div className="tower-plan-result">
                      <p className="tower-plan-summary">
                        目标：{plan.target === 'stairs' ? '向上的楼梯' : '星辉之台'} ·{' '}
                        {plan.steps.length} 次操作 · 预计损失 {plan.damage} 生命
                      </p>
                      <p className="tower-plan-route">
                        {plan.steps.map((direction) => directionGlyph[direction]).join(' ')}
                      </p>
                      <p className="tower-muted">
                        消耗 {plan.keysUsed} 把钥匙，击败 {plan.fights}{' '}
                        名敌人；遇到敌人时按两次同方向。
                      </p>
                    </div>
                  ) : (
                    <p className="tower-plan-fail" role="alert">
                      {plan.reason}
                    </p>
                  ))}
              </section>

              <section className="tower-panel" aria-labelledby="tower-log-title">
                <h2 id="tower-log-title">
                  <Footprints size={14} aria-hidden="true" /> 塔内记录
                </h2>
                {game.log.length ? (
                  <ol className="tower-log">
                    {game.log.slice(0, 6).map((entry) => (
                      <li key={entry.id}>
                        <time dateTime={entry.at}>
                          {new Date(entry.at).toLocaleTimeString('zh-CN', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </time>
                        {entry.text}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="tower-muted">还没有行动记录。</p>
                )}
              </section>

              <details className="tower-panel tower-help">
                <summary>规则与操作</summary>
                <Rules />
              </details>
            </aside>
          </div>
        ) : (
          <ResultScreen game={game} report={battle} onRestart={begin} />
        )}
      </div>
    </>
  );
}

function displayedKind(game: GameSave, floor: FloorDef, x: number, y: number): TileKind {
  if (game.removed.includes(tileKey(game.floor, x, y))) return 'floor';
  return tileKindAt(floor, x, y);
}

function TileGlyph({ kind }: { kind: TileKind | 'player' }) {
  switch (kind) {
    case 'player':
      return <span className="tower-player-mark">你</span>;
    case 'stairs':
      return <ArrowUp aria-hidden="true" />;
    case 'key':
      return <KeyRound aria-hidden="true" />;
    case 'potion':
      return <FlaskConical aria-hidden="true" />;
    case 'attack':
      return <Swords aria-hidden="true" />;
    case 'defense':
      return <Shield aria-hidden="true" />;
    case 'door':
      return <DoorClosed aria-hidden="true" />;
    case 'enemy':
      return <Skull aria-hidden="true" />;
    case 'boss':
      return <Crown aria-hidden="true" />;
    case 'altar':
      return <Sparkles aria-hidden="true" />;
    default:
      return null;
  }
}

function goalText(game: GameSave, foes: FloorFoe[]): string {
  if (game.floor === FLOORS.length - 1) {
    return foes.some((foe) => foe.boss)
      ? '目标：击败塔心守卫，踏上星辉之台。'
      : '目标：踏上星辉之台。';
  }
  const next = FLOORS[game.floor + 1];
  return next
    ? `目标：找到钥匙打开门，登上通往第 ${game.floor + 2} 层「${next.name}」的楼梯。`
    : '目标：登上楼梯。';
}

function FatalDialog({
  prompt,
  hp,
  onCancel,
  onConfirm,
}: {
  prompt: FatalPrompt;
  hp: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  return (
    <section
      className="tower-dialog tower-dialog-danger"
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <h3 id={titleId}>这场战斗会耗尽生命</h3>
      <p id={descriptionId}>
        与{prompt.enemy.name}开战预计损失 {prompt.preview.damage} 点生命，而你当前只有 {hp}{' '}
        点。仍要开战吗？
      </p>
      <div className="tower-dialog-actions">
        <button type="button" onClick={onCancel}>
          取消
        </button>
        <button type="button" className="tower-danger" onClick={onConfirm}>
          仍要开战
        </button>
      </div>
    </section>
  );
}

function RestartDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const titleId = useId();
  return (
    <section className="tower-dialog" role="alertdialog" aria-labelledby={titleId}>
      <h3 id={titleId}>重新开始？</h3>
      <p>当前进度会被清除，并从第 1 层重新出发。最佳纪录会保留。</p>
      <div className="tower-dialog-actions">
        <button type="button" onClick={onCancel}>
          继续爬塔
        </button>
        <button type="button" className="tower-danger" onClick={onConfirm}>
          确认重开
        </button>
      </div>
    </section>
  );
}

function BattleReportView({ report, onClose }: { report: BattleReport; onClose?: () => void }) {
  const titleId = useId();
  return (
    <section className="tower-battle" aria-labelledby={titleId}>
      <div className="tower-battle-head">
        <h3 id={titleId}>战斗经过 · {report.enemy.name}</h3>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="收起战斗经过">
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      <p>
        {report.won
          ? `经过 ${report.turns} 回合击败对手，共损失 ${report.damage} 点生命。`
          : `对手在 ${report.turns} 回合内击倒了你。`}
      </p>
      <ol className="tower-rounds">
        {report.rounds.map((round) => (
          <li key={round.round}>
            第 {round.round} 回合：你造成 {round.playerHit} 伤害，敌人剩余 {round.enemyHp} 生命；
            {round.enemyHit > 0
              ? `你受到 ${round.enemyHit} 伤害，剩余 ${round.playerHp} 生命`
              : '你没有受到伤害'}
            。
          </li>
        ))}
      </ol>
      {report.truncated && (
        <p className="tower-muted">回合较多，仅显示前 {report.rounds.length} 回合。</p>
      )}
    </section>
  );
}

function StartScreen({ onStart }: { onStart: () => void }) {
  const titleId = useId();
  return (
    <section className="tower-start" aria-labelledby={titleId}>
      <div className="tower-start-intro">
        <span className="tower-start-mark" aria-hidden="true">
          <Castle size={30} />
        </span>
        <h2 id={titleId} className="tower-start-title">
          准备爬塔
        </h2>
        <p>
          一座原创的六层小塔，每层只有一间规则清晰的房间。管理生命、钥匙与药水，靠路线推演避开致命战斗，登上星辉之台。
        </p>
        <p className="tower-start-empty" role="status">
          尚无存档。开始后会自动保存到当前账号。
        </p>
        <button type="button" className="tower-primary" onClick={onStart}>
          <Footprints size={17} aria-hidden="true" /> 开始爬塔
        </button>
      </div>
      <section className="tower-start-rules" aria-label="怎么玩">
        <h2>怎么玩</h2>
        <Rules />
      </section>
    </section>
  );
}

function ResultScreen({
  game,
  report,
  onRestart,
}: {
  game: GameSave;
  report: BattleReport | null;
  onRestart: () => void;
}) {
  const won = game.status === 'won';
  const floor = floorAt(game.floor);
  const titleId = useId();
  return (
    <section
      className={won ? 'tower-result is-won' : 'tower-result is-lost'}
      aria-labelledby={titleId}
    >
      <p className="tower-eyebrow">{won ? '通关' : '本次结束'}</p>
      <h2 id={titleId}>{won ? '登顶成功' : '生命耗尽，爬塔结束'}</h2>
      <p>
        {won
          ? `你击败了${floor.boss?.name ?? '塔心守卫'}，踏上星辉之台。`
          : `本次止步于第 ${game.floor + 1} 层「${floor.name}」。先使用药水、收集宝石或调整路线，再试一次。`}
      </p>
      <dl className="tower-result-grid">
        <div>
          <dt>到达层数</dt>
          <dd>第 {game.floor + 1} 层</dd>
        </div>
        <div>
          <dt>行动步数</dt>
          <dd>{game.steps}</dd>
        </div>
        <div>
          <dt>剩余生命</dt>
          <dd>
            {game.hp} / {game.maxHp}
          </dd>
        </div>
        <div>
          <dt>最佳纪录</dt>
          <dd>{game.bestFloor} 层</dd>
        </div>
        <div>
          <dt>爬塔次数</dt>
          <dd>{game.runs}</dd>
        </div>
        <div>
          <dt>攻击 / 防御</dt>
          <dd>
            {game.atk} / {game.def}
          </dd>
        </div>
      </dl>
      {report && <BattleReportView report={report} />}
      <div className="tower-result-actions">
        <button type="button" className="tower-primary" onClick={onRestart}>
          <RotateCcw size={16} aria-hidden="true" /> {won ? '再爬一次' : '重新挑战'}
        </button>
      </div>
      <details className="tower-help">
        <summary>规则与操作</summary>
        <Rules />
      </details>
    </section>
  );
}

function Rules() {
  return (
    <ol className="tower-rules">
      <li>用方向键或方向按钮移动一格；先点击棋盘区域，方向键就会生效。</li>
      <li>
        走进敌人即进行回合制战斗。你每回合先手，击杀敌人的那回合不会受到反击；战斗后你停在原地，再按一次同方向即可前进。你的每回合伤害至少为
        1。
      </li>
      <li>
        战斗损失 =（击败敌人所需回合数 − 1）×（敌人攻击 − 你的防御），最低为
        0。敌人卡片会给出预计损失。
      </li>
      <li>
        钥匙用于开门；药水可随时使用，恢复 {POTION_HEAL} 点生命；攻击、防御宝石永久提升对应属性。
      </li>
      <li>生命归零时本次爬塔结束，可从第 1 层重新挑战。击败塔心守卫并踏上星辉之台即可通关。</li>
    </ol>
  );
}
