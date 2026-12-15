import { Bookmark, Check, Dices, FileUp, History, RotateCcw, Utensils } from 'lucide-react';
import { useState, type ChangeEvent } from 'react';
import { newId } from '../../shell/id';
import { useOfficialAppState } from '../useOfficialAppState';
import { campusFoodId } from './manifest';
import {
  decodeFoodState,
  emptyFilters,
  exampleMenu,
  matchingMeals,
  MAX_CHOICES,
  MAX_FAVORITES,
  MAX_IMPORT_BYTES,
  mealKey,
  parsePrice,
  readMenu,
  type Filters,
  type FoodState,
  type Meal,
} from './menu';
import './campus-food.css';

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const listFilters = [
  ['campus', '园区'],
  ['slot', '餐别'],
  ['flavor', '口味'],
] as const;
type FoodStore = ReturnType<typeof useOfficialAppState<FoodState>>;

export default function App() {
  const state = useOfficialAppState(campusFoodId, decodeFoodState);
  return (
    <div className="campus-food">
      {state.data && state.scopeKey !== null ? (
        <FoodBoard key={state.scopeKey} state={state} initial={state.data} />
      ) : (
        <section className="campus-food-placeholder">
          <Utensils aria-hidden="true" />
          <h1>北理工园区吃什么</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable'
                ? '当前账号无法访问菜单。'
                : '正在读取菜单与用餐记录。'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function FoodBoard({ state, initial }: { state: FoodStore; initial: FoodState }) {
  const [draft, setDraft] = useState(initial);
  const [menuText, setMenuText] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [importNotice, setImportNotice] = useState('');
  const [recommendation, setRecommendation] = useState<Meal>();
  const menu = draft.menu ?? exampleMenu;
  const matches = matchingMeals(menu, draft.filters);
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const busy = state.status === 'saving' || state.status === 'loading';
  const needsReload = state.status === 'conflict' || state.error?.kind === 'decode';
  const budgetError =
    Boolean(draft.filters.budget.trim()) && parsePrice(draft.filters.budget.trim()) === null;

  function chooseFilter(key: keyof Filters, value: string) {
    setRecommendation(undefined);
    setDraft((current) => ({ ...current, filters: { ...current.filters, [key]: value } }));
  }

  function pick() {
    const meal = matches[Math.floor(Math.random() * matches.length)];
    if (!meal) return;
    const choice = { id: newId(), meal, at: new Date().toISOString() };
    setRecommendation(meal);
    setDraft((current) => ({
      ...current,
      history: [choice, ...current.history].slice(0, MAX_CHOICES),
    }));
  }

  function replaceMenu(imported: Meal[] | null) {
    setRecommendation(undefined);
    setDraft((current) => ({
      ...current,
      menu: imported,
      filters: { ...emptyFilters, budget: current.filters.budget },
    }));
  }

  function importMenu(text: string) {
    setImportNotice('');
    try {
      const imported = readMenu(text);
      setImportError('');
      setMenuText('');
      replaceMenu(imported);
      setImportNotice(`已导入 ${imported.length} 道餐点。`);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : '菜单读取失败，请重试。');
    }
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setImportNotice('');
    if (file.size > MAX_IMPORT_BYTES) {
      setImportError('菜单不能超过 64 KiB。');
      return;
    }
    setImportBusy(true);
    try {
      importMenu(await file.text());
    } catch {
      setImportError('无法读取文件。请另存为 UTF-8 文本后重试。');
    } finally {
      setImportBusy(false);
    }
  }

  function toggleFavorite(meal: Meal) {
    const key = mealKey(meal);
    setDraft((current) => {
      const matching = current.favorites.findIndex((item) => mealKey(item) === key);
      const favorites =
        matching === -1
          ? [meal, ...current.favorites].slice(0, MAX_FAVORITES)
          : current.favorites.filter((_, index) => index !== matching);
      return { ...current, favorites };
    });
  }

  async function reload() {
    const loaded = await state.reload();
    if (loaded) {
      setDraft(loaded);
      setRecommendation(undefined);
    }
  }

  function save() {
    if (budgetError || busy || needsReload || !dirty) return;
    const normalized = {
      ...draft,
      filters: { ...draft.filters, budget: draft.filters.budget.trim() },
    };
    void state.save(normalized).then((saved) => {
      if (saved) setDraft((current) => (current === draft ? normalized : current));
    });
  }

  return (
    <>
      <header className="campus-food-header">
        <div>
          <h1>北理工园区吃什么</h1>
          <p className="campus-food-source">
            <span>{draft.menu ? '自带菜单' : '本地示例菜单'}</span>
            <span>{draft.menu ? `${menu.length} 道餐点` : '价格和供应以现场为准'}</span>
          </p>
        </div>
        <div className="campus-food-save">
          <button
            type="button"
            onClick={save}
            disabled={busy || !dirty || budgetError || needsReload}
          >
            <Check size={17} aria-hidden="true" /> 保存用餐记录
          </button>
          <span role="status">
            {busy
              ? state.status === 'saving'
                ? '正在保存…'
                : '正在读取…'
              : dirty
                ? '有未保存的更改'
                : state.revision
                  ? '用餐记录已保存'
                  : ''}
          </span>
        </div>
      </header>
      {state.error && (
        <div className="campus-food-error" role="alert">
          {state.error.message}
          {(needsReload || state.error.phase === 'load') && (
            <button type="button" disabled={busy} onClick={() => void reload()}>
              <RotateCcw size={15} aria-hidden="true" /> 载入已保存版本
            </button>
          )}
        </div>
      )}

      <div className="campus-food-board">
        <section className="campus-food-menu" aria-label="菜单筛选">
          <div className="campus-food-filters">
            {listFilters.map(([key, label]) => (
              <label key={key}>
                {label}
                <select
                  value={draft.filters[key]}
                  onChange={(event) => chooseFilter(key, event.target.value)}
                >
                  <option value="">不限</option>
                  {[...new Set(menu.map((meal) => meal[key]))].map((option) => (
                    <option value={option} key={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <label>
              预算上限（元）
              <input
                inputMode="decimal"
                placeholder="不限"
                value={draft.filters.budget}
                onChange={(event) => chooseFilter('budget', event.target.value)}
                aria-invalid={budgetError}
              />
            </label>
          </div>
          {budgetError && (
            <p className="campus-food-error" role="alert">
              请输入 0 到 9999.99 元的金额。
            </p>
          )}
          <div className="campus-food-menu-heading">
            <h2>
              餐点 <span>{matches.length}</span>
            </h2>
            <button
              type="button"
              className="campus-food-pick"
              onClick={pick}
              disabled={!matches.length}
            >
              <Dices size={19} aria-hidden="true" /> 帮我选
            </button>
          </div>
          <section className="campus-food-recommendation" aria-label="本次推荐" aria-live="polite">
            {recommendation && (
              <>
                <span>本次推荐</span>
                <strong>{recommendation.name}</strong>
                <span>
                  {recommendation.campus} · {currency.format(recommendation.cents / 100)}
                </span>
              </>
            )}
          </section>
          {matches.length ? (
            <ul className="campus-food-rows" aria-label="符合条件的餐点">
              {matches.map((meal) => {
                const id = mealKey(meal);
                const favorite = draft.favorites.some((item) => mealKey(item) === id);
                const atLimit = draft.favorites.length >= MAX_FAVORITES && !favorite;
                return (
                  <li key={id}>
                    <div>
                      <strong>{meal.name}</strong>
                      <small>
                        {meal.campus} · {meal.slot} · {meal.flavor}
                      </small>
                    </div>
                    <span>{currency.format(meal.cents / 100)}</span>
                    <button
                      type="button"
                      aria-label={`${favorite ? '取消收藏' : '收藏'} ${meal.name}`}
                      title={atLimit ? '收藏已满，请先取消一项收藏。' : undefined}
                      aria-pressed={favorite}
                      disabled={atLimit}
                      onClick={() => toggleFavorite(meal)}
                    >
                      <Bookmark
                        size={19}
                        fill={favorite ? 'currentColor' : 'none'}
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            !budgetError && (
              <p className="campus-food-empty">没有符合条件的餐点。试试提高预算或放宽筛选。</p>
            )
          )}
        </section>

        <aside className="campus-food-notebook">
          <section aria-label="我的收藏">
            <h2>
              <Bookmark size={16} aria-hidden="true" /> 我的收藏
            </h2>
            {draft.favorites.length ? (
              <ul>
                {draft.favorites.map((meal) => (
                  <li key={mealKey(meal)}>
                    <strong>{meal.name}</strong>
                    <small>
                      {meal.campus} · {currency.format(meal.cents / 100)}
                    </small>
                    <button
                      type="button"
                      aria-label={`移除 ${meal.name}`}
                      onClick={() => toggleFavorite(meal)}
                    >
                      移除
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p>收藏常吃的餐点，方便下次查看。</p>
            )}
          </section>
          <section aria-label="选择记录">
            <h2>
              <History size={16} aria-hidden="true" /> 选择记录
            </h2>
            {draft.history.length ? (
              <ol>
                {draft.history.map(({ id, at, meal }) => (
                  <li key={id}>
                    <strong>{meal.name}</strong>
                    <small>{meal.campus}</small>
                    <time dateTime={at}>{dateTime.format(new Date(at))}</time>
                  </li>
                ))}
              </ol>
            ) : (
              <p>每次抽选的结果都可以在这里找到。</p>
            )}
          </section>
        </aside>
      </div>

      <details className="campus-food-import">
        <summary>
          <FileUp size={17} aria-hidden="true" /> 导入自己的菜单
        </summary>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            importMenu(menuText);
          }}
        >
          <p>每行一道餐点，按餐点、园区、餐别、价格、口味排列，用竖线或制表符隔开。</p>
          <label>
            粘贴菜单
            <textarea
              rows={4}
              maxLength={MAX_IMPORT_BYTES}
              placeholder="番茄鸡蛋面|良乡校区|午餐|13.50|清淡"
              value={menuText}
              onChange={(event) => setMenuText(event.target.value)}
            />
          </label>
          <div className="campus-food-import-actions">
            <button type="submit" disabled={importBusy}>
              使用这份菜单
            </button>
            <label>
              从文件读取
              <input
                type="file"
                accept=".txt,.tsv,text/plain,text/tab-separated-values"
                onChange={(event) => void importFile(event)}
                disabled={importBusy}
              />
            </label>
            {draft.menu && (
              <button
                type="button"
                disabled={importBusy}
                onClick={() => {
                  replaceMenu(null);
                  setImportError('');
                  setImportNotice('已切换到本地示例菜单。');
                }}
              >
                恢复示例
              </button>
            )}
          </div>
          {importError && (
            <p className="campus-food-error" role="alert">
              {importError}
            </p>
          )}
          {importNotice && <p role="status">{importNotice}</p>}
        </form>
      </details>
    </>
  );
}
