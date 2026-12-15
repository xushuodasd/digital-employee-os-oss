import { BookOpen, Crown, Hammer, Hourglass, RotateCcw, ScrollText } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useOfficialAppState } from '../useOfficialAppState';
import { threeKingdomsAppId } from './manifest';
import {
  buyUpgrade,
  canBuyUpgrade,
  canChoose,
  decodeGameState,
  deadlineText,
  deferTurn,
  effectsSummary,
  emptyGameState,
  eventCause,
  findEvent,
  incomeFor,
  MAX_UPGRADE_LEVEL,
  requirementSummary,
  RESOURCE_HINTS,
  RESOURCE_KEYS,
  RESOURCE_LABELS,
  resolveChoice,
  ROLE_LIST,
  ROLES,
  startCampaign,
  TOTAL_TURNS,
  UPGRADES,
  UPGRADE_KEYS,
  upgradeCost,
  VICTORY_FLOOR,
  type GameChoice,
  type GameState,
  type Role,
  type RoleId,
  type UpgradeKey,
} from './three-kingdoms';
import './three-kingdoms.css';

type GameStore = ReturnType<typeof useOfficialAppState<GameState>>;

function formatSigned(value: number) {
  return value > 0 ? `+${value}` : String(value);
}

function formatSeed(seed: number) {
  return seed.toString(16).toUpperCase().padStart(8, '0');
}

export default function App() {
  const state = useOfficialAppState(threeKingdomsAppId, decodeGameState);
  return (
    <div className="tk-app">
      {state.data && state.scopeKey !== null ? (
        <GameEditor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="tk-placeholder">
          <Crown size={30} aria-hidden="true" />
          <h1>重生之我在三国当皇帝</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问本纪存档。' : '正在读取本纪存档。'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function GameEditor({ initial, state }: { initial: GameState; state: GameStore }) {
  const [game, setGame] = useState<GameState>(initial);
  const latest = useRef<GameState>(initial);
  const [localError, setLocalError] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);

  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const saved = state.data;
  const dirty = !saved || JSON.stringify(game) !== JSON.stringify(saved);

  function commit(next: GameState) {
    let verified: GameState;
    try {
      verified = decodeGameState(next as unknown as Record<string, unknown>);
    } catch {
      setLocalError('当前进度未通过本地存档校验，尚未发送保存。请重试。');
      return;
    }
    setLocalError('');
    setReloaded(false);
    latest.current = verified;
    setGame(verified);
    void state.save(verified);
  }

  function retrySave() {
    setLocalError('');
    commit(latest.current);
  }

  async function reloadSaved() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (!saved) return;
    latest.current = saved;
    setGame(saved);
    setReloaded(false);
    setLocalError('');
  }

  function startRole(roleId: RoleId) {
    if (busy || needsReload) return;
    setConfirmRestart(false);
    commit(startCampaign(roleId));
  }

  function restart() {
    if (busy || needsReload) return;
    setConfirmRestart(false);
    commit(emptyGameState());
  }

  function choose(choice: GameChoice) {
    if (busy || needsReload) return;
    commit(resolveChoice(game, choice.id));
  }

  function defer() {
    if (busy || needsReload) return;
    commit(deferTurn(game));
  }

  function improve(key: UpgradeKey) {
    if (busy || needsReload) return;
    commit(buyUpgrade(game, key));
  }

  const saveStatus =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在读取存档…'
        : state.error
          ? needsReload
            ? '存档需要重新加载'
            : '有进度未能保存'
          : dirty
            ? '有未保存的进度'
            : state.revision
              ? '进度已保存'
              : '本局进度将自动保存';

  return (
    <>
      <header className="tk-header">
        <div className="tk-brand">
          <Crown size={26} aria-hidden="true" />
          <div>
            <h1>重生之我在三国当皇帝</h1>
            <p role="status">{saveStatus}</p>
          </div>
        </div>
        <div className="tk-header-info">
          {game.roleId !== null && (
            <>
              <span>
                {game.status === 'campaign' ? `第 ${game.turn} / ${TOTAL_TURNS} 季` : '本纪已终'}
              </span>
              <span className="tk-seed">种子 {formatSeed(game.seed)}</span>
            </>
          )}
          {game.roleId !== null &&
            game.status === 'campaign' &&
            (confirmRestart ? (
              <span className="tk-confirm">
                <span>当前进度将丢失。</span>
                <button type="button" disabled={busy || needsReload} onClick={restart}>
                  确认重开
                </button>
                <button type="button" onClick={() => setConfirmRestart(false)}>
                  取消
                </button>
              </span>
            ) : (
              <button
                type="button"
                disabled={busy || needsReload}
                onClick={() => setConfirmRestart(true)}
              >
                <RotateCcw size={14} aria-hidden="true" /> 重开新朝
              </button>
            ))}
        </div>
      </header>

      {state.error && (
        <div role="alert" className="tk-alert">
          <p>{state.error.message}</p>
          {needsReload ? (
            <button type="button" disabled={busy} onClick={() => void reloadSaved()}>
              <RotateCcw size={15} aria-hidden="true" /> 重新加载存档
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={retrySave}>
              重试保存
            </button>
          )}
        </div>
      )}
      {localError && (
        <p role="alert" className="tk-alert">
          {localError}
        </p>
      )}
      {reloaded && (
        <div className="tk-notice">
          <p role="status">已载入最新存档，你当前的进度仍保留。</p>
          <button type="button" onClick={adoptSaved}>
            采用已保存进度
          </button>
        </div>
      )}

      {game.roleId === null ? (
        <RoleSelection onStart={startRole} disabled={busy || needsReload} />
      ) : game.status === 'campaign' ? (
        <Campaign
          game={game}
          disabled={busy || needsReload}
          onChoose={choose}
          onDefer={defer}
          onUpgrade={improve}
        />
      ) : (
        <EndingPanel game={game} disabled={busy || needsReload} onRestart={restart} />
      )}
    </>
  );
}

function RoleSelection({
  onStart,
  disabled,
}: {
  onStart: (roleId: RoleId) => void;
  disabled: boolean;
}) {
  return (
    <section className="tk-lobby" aria-labelledby="tk-lobby-title">
      <div className="tk-lobby-intro">
        <p className="tk-kicker">本纪 · 初平元年</p>
        <h2 id="tk-lobby-title">择一身份，重写汉末</h2>
        <p>
          你带着后世记忆在汉末醒来。此后十季，每一次决断都会改变国势；威望与民心既是筹码，也是催命符。
        </p>
      </div>
      <div className="tk-role-grid">
        {ROLE_LIST.map((role) => (
          <RoleCard key={role.id} role={role} disabled={disabled} onStart={onStart} />
        ))}
      </div>
      <p className="tk-footnote">
        事件由本地种子推演，不联网；每次决断后自动保存。十季后威望与民心均不低于 {VICTORY_FLOOR}
        ，方可中兴汉祚。
      </p>
    </section>
  );
}

function RoleCard({
  role,
  disabled,
  onStart,
}: {
  role: Role;
  disabled: boolean;
  onStart: (roleId: RoleId) => void;
}) {
  return (
    <article className="tk-role-card" data-role={role.id}>
      <div className="tk-role-heading">
        <h3>{role.name}</h3>
        <span>{role.subtitle}</span>
      </div>
      <p>{role.description}</p>
      <dl className="tk-role-stats">
        {RESOURCE_KEYS.map((key) => (
          <div key={key}>
            <dt>{RESOURCE_LABELS[key]}</dt>
            <dd>{role.resources[key]}</dd>
          </div>
        ))}
      </dl>
      <p className="tk-role-trait">{role.trait}</p>
      <button type="button" disabled={disabled} onClick={() => onStart(role.id)}>
        以{role.name}开局
      </button>
    </article>
  );
}

function Campaign({
  game,
  disabled,
  onChoose,
  onDefer,
  onUpgrade,
}: {
  game: GameState;
  disabled: boolean;
  onChoose: (choice: GameChoice) => void;
  onDefer: () => void;
  onUpgrade: (key: UpgradeKey) => void;
}) {
  const pending = game.pending;
  const event = pending ? findEvent(pending.eventId) : undefined;
  const income = incomeFor(game);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, [game.turn, event?.id]);
  if (!pending || !event) {
    return (
      <p role="alert" className="tk-alert">
        史官暂未呈报本季事件。请重新加载存档。
      </p>
    );
  }
  const lastChance = pending.dueTurn <= game.turn;

  return (
    <div className="tk-workspace">
      <main className="tk-main">
        <article className="tk-event" aria-labelledby="tk-event-title">
          <div className="tk-event-meta">
            <span>
              第 {game.turn} 季 · {event.category}
            </span>
            <span className="tk-deadline">
              <Hourglass size={14} aria-hidden="true" /> {deadlineText(pending, game.turn)}
            </span>
          </div>
          <h2 id="tk-event-title" ref={headingRef} tabIndex={-1}>
            {event.title}
          </h2>
          <p className="tk-event-body">{event.body}</p>
          <p className="tk-event-cause">
            <strong>起因</strong>
            {eventCause(event.id, game)}
          </p>
          <div className="tk-choices">
            {event.choices.map((choice) => {
              const allowed = canChoose(game, choice);
              const requirements = choice.requires ?? [];
              return (
                <button
                  key={choice.id}
                  type="button"
                  className="tk-choice"
                  disabled={disabled || !allowed}
                  onClick={() => onChoose(choice)}
                >
                  <span className="tk-choice-head">
                    <strong>{choice.label}</strong>
                    <span className="tk-choice-effects">{effectsSummary(choice.effects)}</span>
                  </span>
                  {requirements.length > 0 && (
                    <span className="tk-choice-requirement" data-met={allowed ? 'yes' : 'no'}>
                      {allowed ? '条件已满足：' : '尚未满足：'}
                      {requirementSummary(requirements)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="tk-defer">
            <button type="button" disabled={disabled} onClick={onDefer}>
              暂缓决断，推进一季
            </button>
            <p>
              {lastChance
                ? `再搁置将逾期：${event.ignore.result}（${effectsSummary(event.ignore.effects)}）`
                : `搁置后仍可在第 ${pending.dueTurn} 季前决断；逾期后果：${effectsSummary(event.ignore.effects)}。`}
            </p>
          </div>
        </article>
        <p className="tk-footnote">每季只能决断或搁置一次；先处理急务，再经营长线。</p>
      </main>
      <Sidebar game={game} income={income} disabled={disabled} onUpgrade={onUpgrade} />
    </div>
  );
}

function Sidebar({
  game,
  income,
  disabled,
  onUpgrade,
}: {
  game: GameState;
  income: ReturnType<typeof incomeFor>;
  disabled: boolean;
  onUpgrade: (key: UpgradeKey) => void;
}) {
  const role = game.roleId ? ROLES[game.roleId] : null;
  const history = game.history.slice(-10).reverse();
  return (
    <aside className="tk-sidebar" aria-label="国势与施政">
      <section className="tk-panel" aria-labelledby="tk-state-title">
        <h2 id="tk-state-title">国势</h2>
        <div className="tk-meters">
          {RESOURCE_KEYS.map((key) => (
            <div key={key} className="tk-meter" data-resource={key}>
              <div className="tk-meter-line">
                <span>{RESOURCE_LABELS[key]}</span>
                <strong>{game.resources[key]}</strong>
                <span className="tk-meter-income">{formatSigned(income[key])}/季</span>
              </div>
              <div className="tk-meter-track" aria-hidden="true">
                <span style={{ width: `${game.resources[key]}%` }} />
              </div>
              <p>{RESOURCE_HINTS[key]}</p>
            </div>
          ))}
        </div>
        <p className="tk-meter-note">每季预计为未计入事件的基础收支。</p>
      </section>

      <section className="tk-panel tk-goal" aria-labelledby="tk-goal-title">
        <h2 id="tk-goal-title">中兴目标</h2>
        <p>
          第 {TOTAL_TURNS} 季末，威望与民心均不低于 {VICTORY_FLOOR}。
        </p>
        <dl>
          <div>
            <dt>威望</dt>
            <dd>
              {game.resources.authority} / {VICTORY_FLOOR}
            </dd>
          </div>
          <div>
            <dt>民心</dt>
            <dd>
              {game.resources.support} / {VICTORY_FLOOR}
            </dd>
          </div>
          <div>
            <dt>余下季数</dt>
            <dd>{Math.max(0, TOTAL_TURNS - game.turn + 1)}</dd>
          </div>
        </dl>
        {role && (
          <p className="tk-role-trait">
            <strong>{role.name}</strong>
            {role.trait}
          </p>
        )}
      </section>

      <section className="tk-panel" aria-labelledby="tk-upgrade-title">
        <h2 id="tk-upgrade-title">
          <Hammer size={16} aria-hidden="true" /> 施政改革
        </h2>
        <ul className="tk-upgrades">
          {UPGRADE_KEYS.map((key) => {
            const level = game.upgrades[key];
            const maxed = level >= MAX_UPGRADE_LEVEL;
            const cost = maxed ? 0 : upgradeCost(key, level);
            const affordable = canBuyUpgrade(game, key);
            const risky = affordable && game.resources.coffers === cost;
            return (
              <li key={key}>
                <div className="tk-upgrade-head">
                  <strong>{UPGRADES[key].name}</strong>
                  <span>
                    {level} / {MAX_UPGRADE_LEVEL} 级
                  </span>
                </div>
                <p>{UPGRADES[key].description}</p>
                <p className="tk-upgrade-effect">{UPGRADES[key].perTurn}（每级）</p>
                <button
                  type="button"
                  aria-label={
                    maxed ? `${UPGRADES[key].name}已修至最高` : `兴修${UPGRADES[key].name}`
                  }
                  disabled={!affordable || disabled}
                  onClick={() => onUpgrade(key)}
                >
                  {maxed ? '已修至最高' : `兴修（${cost} 钱粮）`}
                </button>
                {risky && <p className="tk-risk">此项会耗尽府库，恐致败亡。</p>}
              </li>
            );
          })}
        </ul>
        <p className="tk-meter-note">兴修不耗一季，但会立即扣除钱粮。</p>
      </section>

      <section className="tk-panel" aria-labelledby="tk-history-title">
        <h2 id="tk-history-title">
          <BookOpen size={16} aria-hidden="true" /> 起居注
        </h2>
        {history.length ? (
          <ol className="tk-history">
            {history.map((entry, index) => (
              <li key={`${entry.turn}-${entry.kind}-${index}`}>
                <span>第 {entry.turn} 季</span>
                <p>{entry.text}</p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="tk-empty">尚无记载。每一次决断都会记录因果。</p>
        )}
      </section>
    </aside>
  );
}

function EndingPanel({
  game,
  disabled,
  onRestart,
}: {
  game: GameState;
  disabled: boolean;
  onRestart: () => void;
}) {
  const ending = game.ending;
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titleRef.current?.focus();
  }, []);
  if (!ending) return null;
  const role = game.roleId ? ROLES[game.roleId] : null;
  return (
    <section className={`tk-ending tk-ending-${ending.kind}`} aria-labelledby="tk-ending-title">
      <p className="tk-kicker">{ending.kind === 'victory' ? '本纪终 · 中兴' : '本纪终 · 败亡'}</p>
      <h2 id="tk-ending-title" ref={titleRef} tabIndex={-1}>
        {ending.title}
      </h2>
      <p className="tk-ending-reason">{ending.reason}</p>
      <div className="tk-ending-grid">
        <div>
          <h3>最终国势</h3>
          <dl className="tk-final-stats">
            {RESOURCE_KEYS.map((key) => (
              <div key={key}>
                <dt>{RESOURCE_LABELS[key]}</dt>
                <dd>{game.resources[key]}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div>
          <h3>身份与改革</h3>
          <p>
            {role?.name ?? '—'} · 在位 {Math.min(ending.turn, TOTAL_TURNS)} 季
          </p>
          <p>
            {UPGRADE_KEYS.map((key) => `${UPGRADES[key].name} ${game.upgrades[key]} 级`).join(
              ' · ',
            )}
          </p>
        </div>
      </div>
      <p className="tk-advice">
        <strong>史官按语</strong>
        {ending.advice}
      </p>
      <div className="tk-ending-actions">
        <button type="button" disabled={disabled} onClick={onRestart}>
          <RotateCcw size={15} aria-hidden="true" /> 重开新朝
        </button>
      </div>
      <section className="tk-ledger-section" aria-labelledby="tk-ledger-title">
        <h3 id="tk-ledger-title">
          <ScrollText size={16} aria-hidden="true" /> 本纪
        </h3>
        <ol className="tk-ledger">
          {game.history.map((entry, index) => (
            <li key={`${entry.turn}-${entry.kind}-${index}`}>
              <span>第 {entry.turn} 季</span>
              <p>{entry.text}</p>
            </li>
          ))}
        </ol>
      </section>
    </section>
  );
}
