import { useId, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import {
  Ban,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns3,
  Download,
  GripVertical,
  Link2,
  Link2Off,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  UserRound,
} from 'lucide-react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { isoDate } from '../text-evidence/source';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  analyzeBoard,
  assigneeLimit,
  boardExportJson,
  boardFileName,
  cardLimit,
  decodeKanban,
  dependencyLimit,
  descriptionLimit,
  moveCard,
  projectTitleLimit,
  statusLabels,
  statuses,
  titleLimit,
  todayIso,
  type CardAnalysis,
  type KanbanBoard,
  type KanbanCard,
  type Status,
} from './kanban';
import { kanbanAppId } from './manifest';
import './kanban.css';

type KanbanState = ReturnType<typeof useOfficialAppState<KanbanBoard>>;
type Filter = 'all' | 'blocked' | 'overdue' | 'cycle' | 'missing';
type Notice = { tone: 'info' | 'error'; text: string } | null;

type CardForm = {
  title: string;
  assignee: string;
  startDate: string;
  dueDate: string;
  description: string;
  dependsOn: string[];
};

const filterOptions: { id: Filter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'blocked', label: '受阻' },
  { id: 'overdue', label: '延期' },
  { id: 'cycle', label: '依赖环' },
  { id: 'missing', label: '依赖缺失' },
];

function emptyCardForm(): CardForm {
  return {
    title: '',
    assignee: '',
    startDate: '',
    dueDate: '',
    description: '',
    dependsOn: [],
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '看板数据有误，请检查后重试。';
}

function cardDateText(card: KanbanCard) {
  if (card.startDate && card.dueDate) return `${card.startDate} 至 ${card.dueDate}`;
  if (card.dueDate) return `截止 ${card.dueDate}`;
  if (card.startDate) return `${card.startDate} 开始`;
  return '未设日期';
}

export default function App() {
  const state = useOfficialAppState(kanbanAppId, decodeKanban);
  return (
    <div className="kb-app">
      {state.data && state.scopeKey !== null ? (
        <KanbanView key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="kb-start">
          <Columns3 size={30} aria-hidden="true" />
          <h1>项目任务看板</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable'
                ? '当前账号无法访问项目看板。'
                : '正在加载已保存的看板。'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function KanbanView({ initial, state }: { initial: KanbanBoard; state: KanbanState }) {
  const [draft, setDraft] = useState<KanbanBoard>(initial);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<CardForm>(emptyCardForm);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [boardError, setBoardError] = useState('');
  const [notice, setNotice] = useState<Notice>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [dragging, setDragging] = useState<string | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const inspector = useRef<HTMLElement>(null);
  const errorsId = useId();

  const today = todayIso();
  const analysis = useMemo(() => analyzeBoard(draft, today), [draft, today]);
  const cardIds = useMemo(() => new Set(draft.cards.map((card) => card.id)), [draft.cards]);
  const selectedCard = selectedId ? draft.cards.find((card) => card.id === selectedId) : undefined;
  const otherCards = selectedCard
    ? draft.cards.filter((card) => card.id !== selectedCard.id)
    : draft.cards;
  const formMissing = form.dependsOn.filter((id) => !cardIds.has(id));
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';

  const canonical = useMemo(() => {
    try {
      return decodeKanban(draft as unknown as Record<string, unknown>);
    } catch {
      return null;
    }
  }, [draft]);
  const currentSaved =
    canonical !== null &&
    state.revision !== null &&
    JSON.stringify(canonical) === JSON.stringify(state.data);
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const atCardLimit = !selectedCard && draft.cards.length >= cardLimit;

  const filterCounts: Record<Filter, number> = {
    all: draft.cards.length,
    blocked: analysis.blockedCount,
    overdue: analysis.overdueCount,
    cycle: analysis.cycleCount,
    missing: analysis.missingCount,
  };

  function matchesFilter(card: KanbanCard) {
    const info = analysis.cards.get(card.id);
    if (!info) return false;
    if (filter === 'all') return true;
    if (filter === 'blocked') return info.blocked;
    if (filter === 'overdue') return info.overdueDays > 0;
    if (filter === 'cycle') return info.cycle !== null;
    return info.missing.length > 0;
  }

  function setFormField<K extends keyof CardForm>(key: K, value: CardForm[K]) {
    setForm((previous) => ({ ...previous, [key]: value }));
    setFormErrors({});
  }

  function resetForm() {
    setSelectedId(null);
    setForm(emptyCardForm());
    setFormErrors({});
  }

  function revealInspector() {
    inspector.current?.scrollIntoView?.({ block: 'nearest' });
    titleInput.current?.focus();
  }

  function startNew() {
    resetForm();
    revealInspector();
  }

  function editTask(card: KanbanCard) {
    setSelectedId(card.id);
    setForm({
      title: card.title,
      assignee: card.assignee,
      startDate: card.startDate,
      dueDate: card.dueDate,
      description: card.description,
      dependsOn: [...card.dependsOn],
    });
    setFormErrors({});
    revealInspector();
  }

  function toggleDependency(id: string, checked: boolean) {
    setForm((previous) => {
      if (!checked) {
        return { ...previous, dependsOn: previous.dependsOn.filter((item) => item !== id) };
      }
      if (previous.dependsOn.includes(id) || previous.dependsOn.length >= dependencyLimit) {
        return previous;
      }
      return { ...previous, dependsOn: [...previous.dependsOn, id] };
    });
    setFormErrors({});
  }

  function submitCard(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors: Record<string, string> = {};
    const title = form.title.trim();
    const assignee = form.assignee.trim();
    if (!title) errors.title = '请输入任务标题。';
    if (assignee.length > assigneeLimit) errors.assignee = `负责人最多 ${assigneeLimit} 个字符。`;
    if (form.startDate && !isoDate(form.startDate)) errors.startDate = '开始日期格式有误。';
    if (form.dueDate && !isoDate(form.dueDate)) errors.dueDate = '截止日期格式有误。';
    if (
      form.startDate &&
      form.dueDate &&
      isoDate(form.startDate) &&
      isoDate(form.dueDate) &&
      form.startDate > form.dueDate
    ) {
      errors.dueDate = '截止日期不能早于开始日期。';
    }
    if (selectedId && !selectedCard) errors.form = '任务已不存在，请重新选择。';
    if (atCardLimit) errors.form = `一张看板最多 ${cardLimit} 个任务。`;
    if (selectedCard && form.dependsOn.includes(selectedCard.id)) {
      errors.dependencies = '任务不能依赖自身。';
    }
    if (form.dependsOn.length > dependencyLimit) {
      errors.dependencies = `每张任务最多 ${dependencyLimit} 个前置依赖。`;
    }
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    const card: KanbanCard = {
      id: selectedCard?.id ?? newId(),
      title,
      description: form.description.trim(),
      assignee,
      startDate: form.startDate,
      dueDate: form.dueDate,
      status: selectedCard?.status ?? 'todo',
      dependsOn: Array.from(new Set(form.dependsOn)),
    };
    setDraft((previous) =>
      selectedCard
        ? {
            ...previous,
            cards: previous.cards.map((item) =>
              item.id === selectedCard.id ? { ...card, status: item.status } : item,
            ),
          }
        : { ...previous, cards: [...previous.cards, card] },
    );
    setNotice({
      tone: 'info',
      text: selectedCard ? `已保存任务「${title}」的修改。` : `已添加任务「${title}」。`,
    });
    setFilter('all');
    resetForm();
    titleInput.current?.focus();
  }

  function deleteTask() {
    if (!selectedCard) return;
    const { id, title } = selectedCard;
    setDraft((previous) => ({
      ...previous,
      cards: previous.cards.filter((card) => card.id !== id),
    }));
    resetForm();
    setNotice({
      tone: 'info',
      text: `已删除「${title}」。仍引用它的任务会显示依赖缺失。`,
    });
  }

  function moveTask(card: KanbanCard, status: Status) {
    const result = moveCard(draft, card.id, status, today);
    if (result.error) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    setDraft(result.board);
    setNotice({ tone: 'info', text: `已将「${card.title}」移到${statusLabels[status]}。` });
  }

  function removeMissingOnCard(cardId: string, dependencyId: string) {
    setDraft((previous) => ({
      ...previous,
      cards: previous.cards.map((card) =>
        card.id === cardId
          ? { ...card, dependsOn: card.dependsOn.filter((id) => id !== dependencyId) }
          : card,
      ),
    }));
    if (selectedCard?.id === cardId) {
      setForm((previous) => ({
        ...previous,
        dependsOn: previous.dependsOn.filter((id) => id !== dependencyId),
      }));
    }
    setNotice({ tone: 'info', text: '已移除失效依赖，可重新选择前置任务。' });
  }

  function removeFormMissing(dependencyId: string) {
    setForm((previous) => ({
      ...previous,
      dependsOn: previous.dependsOn.filter((id) => id !== dependencyId),
    }));
    setFormErrors({});
  }

  async function saveBoard() {
    setBoardError('');
    if (!draft.title.trim()) {
      setBoardError('请填写项目名称。');
      return;
    }
    let board: KanbanBoard;
    try {
      board = decodeKanban(draft as unknown as Record<string, unknown>);
    } catch (error) {
      setBoardError(errorMessage(error));
      return;
    }
    board = { ...board, title: board.title.trim() };
    setDraft(board);
    setReloaded(false);
    await state.save(board);
  }

  function exportBoard() {
    setBoardError('');
    try {
      const board = decodeKanban(draft as unknown as Record<string, unknown>);
      saveBlobDownload(
        new Blob([boardExportJson(board, today)], {
          type: 'application/json;charset=utf-8',
        }),
        boardFileName(board.title, today),
      );
      setNotice({ tone: 'info', text: '已导出项目看板 JSON。' });
    } catch (error) {
      setBoardError(errorMessage(error));
    }
  }

  async function reloadLatest() {
    const latest = await state.reload();
    if (latest !== null) {
      setReloaded(true);
      setBoardError('');
    }
  }

  function adoptSaved() {
    if (!state.data) return;
    setDraft(state.data);
    resetForm();
    setReloaded(false);
    setBoardError('');
    setNotice({ tone: 'info', text: '已采用保存版本。' });
  }

  function dragStart(event: DragEvent<HTMLElement>, cardId: string) {
    setDragging(cardId);
    event.dataTransfer.setData('text/plain', cardId);
    event.dataTransfer.effectAllowed = 'move';
  }

  function dropOnColumn(event: DragEvent<HTMLElement>, status: Status) {
    event.preventDefault();
    const cardId = event.dataTransfer.getData('text/plain') || dragging;
    setDragging(null);
    if (!cardId) return;
    const card = draft.cards.find((item) => item.id === cardId);
    if (card) moveTask(card, status);
  }

  const visibleCards = draft.cards.filter((card) => matchesFilter(card));

  return (
    <>
      <header className="kb-header">
        <div className="kb-brand">
          <Columns3 size={24} aria-hidden="true" />
          <div>
            <h1>项目任务看板</h1>
            <p role="status">
              {state.status === 'saving'
                ? '正在保存…'
                : state.status === 'loading'
                  ? '正在加载…'
                  : state.error
                    ? '保存未完成'
                    : currentSaved
                      ? '看板已保存'
                      : dirty
                        ? '有未保存的更改'
                        : ''}
            </p>
          </div>
        </div>
        <div className="kb-header-actions">
          <button type="button" onClick={startNew}>
            <Plus size={15} aria-hidden="true" /> 新建任务
          </button>
          <button type="button" onClick={exportBoard}>
            <Download size={15} aria-hidden="true" /> 导出 JSON
          </button>
          <button
            type="button"
            className="kb-primary"
            disabled={busy || needsReload || currentSaved}
            onClick={() => void saveBoard()}
          >
            <Save size={15} aria-hidden="true" /> 保存看板
          </button>
        </div>
      </header>

      <div className="kb-project">
        <label>
          <span>项目名称</span>
          <input
            aria-label="项目名称"
            value={draft.title}
            maxLength={projectTitleLimit}
            onChange={(event) => {
              const nextTitle = event.currentTarget.value;
              setDraft((previous) => ({ ...previous, title: nextTitle }));
              setBoardError('');
            }}
          />
        </label>
        <p className="kb-project-summary">
          {draft.cards.length} 个任务 · {analysis.byStatus.done} 个已完成
        </p>
      </div>

      <div className="kb-banners">
        {state.error && (
          <div role="alert" className="kb-alert">
            <p>{state.error.message}</p>
            {needsReload && (
              <button type="button" onClick={() => void reloadLatest()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        )}
        {reloaded && (
          <div className="kb-info">
            <p role="status">已加载最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved}>
              采用已保存的看板
            </button>
          </div>
        )}
        {boardError && (
          <div role="alert" className="kb-alert">
            <p>{boardError}</p>
          </div>
        )}
        {notice && (
          <p
            role={notice.tone === 'error' ? 'alert' : 'status'}
            className={`kb-notice kb-notice-${notice.tone}`}
          >
            {notice.text}
          </p>
        )}
      </div>

      <div className="kb-workspace">
        <main className="kb-main" aria-label="任务看板区域">
          {draft.cards.length > 0 && (
            <nav className="kb-risks" aria-label="按风险筛选任务">
              {filterOptions.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  className="kb-filter"
                  aria-pressed={filter === id}
                  onClick={() => setFilter(id)}
                >
                  {label} <strong>{filterCounts[id]}</strong>
                </button>
              ))}
            </nav>
          )}

          {draft.cards.length === 0 ? (
            <section className="kb-empty" aria-label="空看板">
              <Columns3 size={34} aria-hidden="true" />
              <h2>还没有任务</h2>
              <p>
                添加第一个任务，填写负责人、日期和前置依赖，再在四列之间移动。看板会自动标出阻塞、延期和依赖环。
              </p>
              <button type="button" className="kb-primary" onClick={startNew}>
                <Plus size={16} aria-hidden="true" /> 添加第一个任务
              </button>
            </section>
          ) : (
            <>
              {visibleCards.length === 0 && (
                <p role="status" className="kb-filter-empty">
                  当前筛选下没有任务。
                </p>
              )}
              <div className="kb-board" aria-label="任务看板">
                {statuses.map((status) => {
                  const cards = visibleCards.filter((card) => card.status === status);
                  return (
                    <section
                      key={status}
                      className="kb-column"
                      data-status={status}
                      aria-label={`${statusLabels[status]}列`}
                      onDragOver={(event) => {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                      }}
                      onDrop={(event) => dropOnColumn(event, status)}
                    >
                      <header className="kb-column-head">
                        <h2>{statusLabels[status]}</h2>
                        <span className="kb-column-count">{cards.length}</span>
                      </header>
                      <div className="kb-column-body">
                        {cards.map((card) => {
                          const info = analysis.cards.get(card.id);
                          if (!info) return null;
                          return (
                            <TaskCard
                              key={card.id}
                              card={card}
                              info={info}
                              dragging={dragging === card.id}
                              onMove={moveTask}
                              onEdit={editTask}
                              onRemoveMissing={removeMissingOnCard}
                              onDragStart={dragStart}
                              onDragEnd={() => setDragging(null)}
                            />
                          );
                        })}
                        {cards.length === 0 && (
                          <p className="kb-column-empty">
                            {filter === 'all' ? '暂无任务' : '没有符合筛选的任务'}
                          </p>
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
            </>
          )}
        </main>

        <aside className="kb-inspector" ref={inspector} aria-label="任务编辑">
          <header className="kb-inspector-head">
            <h2>{selectedCard ? '编辑任务' : '新建任务'}</h2>
            <p>
              {selectedCard
                ? `当前状态：${statusLabels[selectedCard.status]}。在卡片上用按钮或拖动调整列。`
                : '填写后加入「待开始」，可继续指派和补全依赖。'}
            </p>
          </header>
          <form className="kb-form" onSubmit={submitCard} noValidate>
            {Object.keys(formErrors).length > 0 && (
              <ul role="alert" className="kb-form-errors" id={errorsId}>
                {Object.entries(formErrors).map(([field, message]) => (
                  <li key={field}>{message}</li>
                ))}
              </ul>
            )}
            <label className="kb-field">
              <span>任务标题</span>
              <input
                ref={titleInput}
                value={form.title}
                maxLength={titleLimit}
                aria-invalid={formErrors.title ? true : undefined}
                aria-describedby={formErrors.title ? errorsId : undefined}
                placeholder="例如：完成验收清单"
                onChange={(event) => setFormField('title', event.currentTarget.value)}
              />
            </label>
            <label className="kb-field">
              <span>负责人</span>
              <input
                value={form.assignee}
                maxLength={assigneeLimit}
                aria-invalid={formErrors.assignee ? true : undefined}
                aria-describedby={formErrors.assignee ? errorsId : undefined}
                placeholder="未指派"
                onChange={(event) => setFormField('assignee', event.currentTarget.value)}
              />
            </label>
            <div className="kb-date-row">
              <label className="kb-field">
                <span>开始日期</span>
                <input
                  type="date"
                  value={form.startDate}
                  aria-invalid={formErrors.startDate ? true : undefined}
                  aria-describedby={formErrors.startDate ? errorsId : undefined}
                  onChange={(event) => setFormField('startDate', event.currentTarget.value)}
                />
              </label>
              <label className="kb-field">
                <span>截止日期</span>
                <input
                  type="date"
                  value={form.dueDate}
                  aria-invalid={formErrors.dueDate ? true : undefined}
                  aria-describedby={formErrors.dueDate ? errorsId : undefined}
                  onChange={(event) => setFormField('dueDate', event.currentTarget.value)}
                />
              </label>
            </div>
            <label className="kb-field">
              <span>任务说明</span>
              <textarea
                rows={3}
                value={form.description}
                maxLength={descriptionLimit}
                placeholder="交付物、边界或验收方式"
                onChange={(event) => setFormField('description', event.currentTarget.value)}
              />
            </label>

            <fieldset className="kb-dependencies">
              <legend>前置依赖</legend>
              <p className="kb-hint">
                勾选需要先完成的任务，最多 {dependencyLimit} 项。依赖未完成时任务会被标为受阻。
              </p>
              {otherCards.length > 0 ? (
                <div className="kb-dependency-list">
                  {otherCards.map((card) => {
                    const checked = form.dependsOn.includes(card.id);
                    const disabled = !checked && form.dependsOn.length >= dependencyLimit;
                    return (
                      <label key={card.id} className="kb-dependency-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          onChange={(event) =>
                            toggleDependency(card.id, event.currentTarget.checked)
                          }
                        />
                        <span className="kb-dependency-title">{card.title}</span>
                        <span className="kb-dependency-status">{statusLabels[card.status]}</span>
                      </label>
                    );
                  })}
                </div>
              ) : (
                <p className="kb-hint">还没有其他任务可设为依赖。</p>
              )}
              {formMissing.length > 0 && (
                <div className="kb-form-warning">
                  <p>表单仍引用不存在的任务：</p>
                  <ul>
                    {formMissing.map((id) => (
                      <li key={id}>
                        <code>{id}</code>
                        <button
                          type="button"
                          aria-label={`移除失效依赖 ${id}`}
                          onClick={() => removeFormMissing(id)}
                        >
                          移除
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </fieldset>

            <div className="kb-form-actions">
              <button type="submit" className="kb-primary" disabled={atCardLimit}>
                <Plus size={15} aria-hidden="true" />
                {selectedCard ? '保存修改' : '添加任务'}
              </button>
              {selectedCard && (
                <button type="button" onClick={resetForm}>
                  取消编辑
                </button>
              )}
            </div>
            {atCardLimit && <p className="kb-hint">一张看板最多 {cardLimit} 个任务。</p>}
            {selectedCard && (
              <button type="button" className="kb-delete" onClick={deleteTask}>
                <Trash2 size={15} aria-hidden="true" /> 删除任务
              </button>
            )}
          </form>
        </aside>
      </div>
    </>
  );
}

type TaskCardProps = {
  card: KanbanCard;
  info: CardAnalysis;
  dragging: boolean;
  onMove: (card: KanbanCard, status: Status) => void;
  onEdit: (card: KanbanCard) => void;
  onRemoveMissing: (cardId: string, dependencyId: string) => void;
  onDragStart: (event: DragEvent<HTMLElement>, cardId: string) => void;
  onDragEnd: () => void;
};

function TaskCard({
  card,
  info,
  dragging,
  onMove,
  onEdit,
  onRemoveMissing,
  onDragStart,
  onDragEnd,
}: TaskCardProps) {
  const index = statuses.indexOf(card.status);
  const previous = index > 0 ? statuses[index - 1] : undefined;
  const next = index >= 0 && index < statuses.length - 1 ? statuses[index + 1] : undefined;
  const waitingText = info.waiting
    .map((dependency) => `「${dependency.title}」（${statusLabels[dependency.status]}）`)
    .join('、');

  return (
    <article
      className="kb-card"
      data-status={card.status}
      data-blocked={info.blocked || undefined}
      data-dragging={dragging || undefined}
      draggable
      aria-label={`任务：${card.title}`}
      onDragStart={(event) => onDragStart(event, card.id)}
      onDragEnd={onDragEnd}
    >
      <header className="kb-card-head">
        <h3>{card.title}</h3>
        {info.blocked && <span className="kb-blocked-mark">受阻</span>}
        <GripVertical size={14} className="kb-grip" aria-hidden="true" />
      </header>

      {card.description && <p className="kb-card-description">{card.description}</p>}
      <p className="kb-card-meta">
        <UserRound size={13} aria-hidden="true" />
        <span>{card.assignee || '未指派'}</span>
      </p>
      <p className="kb-card-meta">
        <CalendarDays size={13} aria-hidden="true" />
        <span>{cardDateText(card)}</span>
      </p>
      {card.dependsOn.length > 0 &&
        info.waiting.length === 0 &&
        info.missing.length === 0 &&
        info.cycle === null && (
          <p className="kb-card-meta">
            <Link2 size={13} aria-hidden="true" />
            <span>前置依赖 {card.dependsOn.length} 项已完成</span>
          </p>
        )}

      {(info.cycle ||
        info.missing.length > 0 ||
        info.waiting.length > 0 ||
        info.overdueDays > 0) && (
        <div className="kb-card-issues">
          {info.cycle && (
            <p className="kb-issue kb-issue-cycle">
              <RefreshCw size={13} aria-hidden="true" />
              <span>{`依赖环：${info.cycle.titles.join(' → ')}`}</span>
            </p>
          )}
          {info.missing.length > 0 && (
            <div className="kb-issue kb-issue-missing">
              <Link2Off size={13} aria-hidden="true" />
              <div>
                <p>依赖任务已不存在：</p>
                <ul className="kb-missing-list">
                  {info.missing.map((id) => (
                    <li key={id}>
                      <code>{id}</code>
                      <button
                        type="button"
                        className="kb-remove-missing"
                        aria-label={`从「${card.title}」移除失效依赖 ${id}`}
                        onClick={() => onRemoveMissing(card.id, id)}
                      >
                        移除失效依赖
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {card.status !== 'done' && info.waiting.length > 0 && (
            <p className="kb-issue kb-issue-blocked">
              <Ban size={13} aria-hidden="true" />
              <span>{`受阻：等待${waitingText}`}</span>
            </p>
          )}
          {info.overdueDays > 0 && (
            <p className="kb-issue kb-issue-overdue">
              <Clock size={13} aria-hidden="true" />
              <span>已延期 {info.overdueDays} 天</span>
            </p>
          )}
        </div>
      )}

      <div className="kb-card-actions">
        <button
          type="button"
          className="kb-step"
          disabled={!previous}
          aria-label={
            previous
              ? `将「${card.title}」移到${statusLabels[previous]}`
              : `「${card.title}」已在第一列`
          }
          title="移到上一列"
          onClick={() => previous && onMove(card, previous)}
        >
          <ChevronLeft size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="kb-step"
          disabled={!next}
          aria-label={
            next ? `将「${card.title}」移到${statusLabels[next]}` : `「${card.title}」已在最后一列`
          }
          title="移到下一列"
          onClick={() => next && onMove(card, next)}
        >
          <ChevronRight size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="kb-edit"
          aria-label={`编辑「${card.title}」`}
          onClick={() => onEdit(card)}
        >
          <Pencil size={13} aria-hidden="true" /> 编辑
        </button>
      </div>
    </article>
  );
}
