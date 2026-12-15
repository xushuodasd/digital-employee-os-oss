import { Bookmark, CupSoda, Link, RotateCcw, Save, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useOfficialAppState } from '../useOfficialAppState';
import { milkTeaId } from './manifest';
import {
  budgetCents,
  decodeMilkTea,
  emptyFilters,
  exampleMenu,
  makeRecipe,
  matchingDrinks,
  MAX_RECIPES,
  readMenuSource,
  type MilkTeaMenu,
  type MilkTeaState,
  type Recipe,
  type Selection,
  type TeaFilters,
} from './menu';
import './milk-tea.css';

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const format = (cents: number) => currency.format(cents / 100);
type TeaStore = ReturnType<typeof useOfficialAppState<MilkTeaState>>;

export default function App() {
  const state = useOfficialAppState(milkTeaId, decodeMilkTea);
  return (
    <div className="milk-tea">
      {state.data && state.scopeKey !== null ? (
        <TeaCounter key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="milk-tea-placeholder">
          <CupSoda aria-hidden="true" />
          <h1>奶茶选择器</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问菜单。' : '正在读取菜单与收藏。'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function recipeKey(recipe: Recipe) {
  return JSON.stringify([
    recipe.drinkId,
    recipe.name,
    recipe.sugar,
    recipe.ice,
    recipe.additions,
    recipe.totalCents,
  ]);
}

function TeaCounter({ initial, state }: { initial: MilkTeaState; state: TeaStore }) {
  const [draft, setDraft] = useState(initial);
  const [endpoint, setEndpoint] = useState('');
  const [sourceError, setSourceError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const sourceRequest = useRef<AbortController | null>(null);
  const menu = draft.menu ?? exampleMenu;
  const candidates = matchingDrinks(menu, draft.filters);
  const selected = menu.drinks.find((drink) => drink.id === draft.selection?.drinkId);
  const recipe = selected && draft.selection ? makeRecipe(selected, draft.selection) : null;
  const budget = budgetCents(draft.filters.budget.trim());
  const invalidBudget = draft.filters.budget.trim() !== '' && budget === null;
  const overBudget = recipe && budget !== null && recipe.totalCents > budget;
  const favorite = recipe && draft.recipes.some((item) => recipeKey(item) === recipeKey(recipe));
  const busy = state.status === 'saving' || state.status === 'loading';
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';

  useEffect(
    () => () => {
      const pending = sourceRequest.current;
      sourceRequest.current = null;
      pending?.abort();
    },
    [],
  );

  function resetMenu(menu: MilkTeaMenu | null) {
    setDraft((current) => ({
      ...current,
      menu,
      filters: { ...emptyFilters, budget: current.filters.budget },
      selection: null,
    }));
  }

  async function connect(address: string) {
    if (sourceRequest.current) return;
    const request = new AbortController();
    sourceRequest.current = request;
    setConnecting(true);
    setSourceError('');
    const deadline = window.setTimeout(() => request.abort(), 8000);
    try {
      const loaded = await readMenuSource(address, request.signal);
      if (sourceRequest.current === request) resetMenu(loaded);
    } catch (error) {
      if (sourceRequest.current !== request) return;
      if (request.signal.aborted) setSourceError('连接超时，已保留当前菜单。');
      else {
        const reason =
          error instanceof Error && !(error instanceof TypeError)
            ? error.message
            : '无法读取菜单。请检查地址以及服务是否允许当前网页访问。';
        setSourceError(reason);
      }
    } finally {
      window.clearTimeout(deadline);
      if (sourceRequest.current === request) {
        sourceRequest.current = null;
        setConnecting(false);
      }
    }
  }

  function adjustFilter(key: keyof TeaFilters, value: string) {
    setDraft((current) => ({ ...current, filters: { ...current.filters, [key]: value } }));
  }

  function chooseDrink(drink: MilkTeaMenu['drinks'][number]) {
    const sugar = draft.filters.sugar || drink.sugar[0];
    const ice = draft.filters.ice || drink.ice[0];
    if (!sugar || !ice) return;
    setDraft((current) => ({
      ...current,
      selection: { drinkId: drink.id, sugar, ice, toppings: [] },
    }));
  }

  function adjustRecipe(patch: Partial<Selection>) {
    setDraft((current) =>
      current.selection ? { ...current, selection: { ...current.selection, ...patch } } : current,
    );
  }

  function save() {
    if (!dirty || busy || connecting || needsReload || invalidBudget) return;
    const normalized = {
      ...draft,
      filters: { ...draft.filters, budget: draft.filters.budget.trim() },
    };
    void state.save(normalized).then((saved) => {
      if (saved) setDraft((current) => (current === draft ? normalized : current));
    });
  }

  async function reload() {
    const loaded = await state.reload();
    if (loaded) setDraft(loaded);
  }

  return (
    <>
      <header className="milk-tea-header">
        <div>
          <h1>奶茶选择器</h1>
          <p>
            <strong>{menu.name}</strong>
            <span>{draft.menu ? `${menu.drinks.length} 款饮品` : '价格仅供体验'}</span>
          </p>
        </div>
        <div className="milk-tea-save">
          <button
            type="button"
            onClick={save}
            disabled={!dirty || busy || connecting || needsReload || invalidBudget}
          >
            <Save size={16} aria-hidden="true" /> 保存菜单与配方
          </button>
          <p role="status">
            {busy
              ? state.status === 'saving'
                ? '正在保存…'
                : '正在读取…'
              : dirty
                ? '有未保存的更改'
                : state.revision
                  ? '菜单与配方已保存'
                  : ''}
          </p>
        </div>
      </header>
      {state.error && (
        <p className="milk-tea-account-error" role="alert">
          {state.error.message}
          {needsReload && (
            <button type="button" disabled={busy} onClick={() => void reload()}>
              载入已保存版本
            </button>
          )}
        </p>
      )}
      <div className="milk-tea-workspace">
        <section className="milk-tea-selection" aria-label="选择饮品">
          <div className="milk-tea-filters">
            <label>
              茶底
              <select
                value={draft.filters.kind}
                onChange={(event) => adjustFilter('kind', event.target.value)}
              >
                <option value="">不限</option>
                {[...new Set(menu.drinks.map(({ kind }) => kind))].map((kind) => (
                  <option key={kind}>{kind}</option>
                ))}
              </select>
            </label>
            <label>
              偏好糖度
              <select
                value={draft.filters.sugar}
                onChange={(event) => adjustFilter('sugar', event.target.value)}
              >
                <option value="">不限</option>
                {[...new Set(menu.drinks.flatMap(({ sugar }) => sugar))].map((sugar) => (
                  <option key={sugar}>{sugar}</option>
                ))}
              </select>
            </label>
            <label>
              偏好冰量
              <select
                value={draft.filters.ice}
                onChange={(event) => adjustFilter('ice', event.target.value)}
              >
                <option value="">不限</option>
                {[...new Set(menu.drinks.flatMap(({ ice }) => ice))].map((ice) => (
                  <option key={ice}>{ice}</option>
                ))}
              </select>
            </label>
            <label>
              预算上限（元）
              <input
                inputMode="decimal"
                placeholder="不限"
                value={draft.filters.budget}
                aria-invalid={invalidBudget}
                onChange={(event) => adjustFilter('budget', event.target.value)}
              />
            </label>
          </div>
          {invalidBudget && <p role="alert">请输入 0 到 9999.99 元的预算。</p>}
          <div className="milk-tea-cards">
            {candidates.map((drink, index) => (
              <button
                type="button"
                key={drink.id}
                aria-pressed={selected?.id === drink.id}
                data-tint={index % 3}
                onClick={() => chooseDrink(drink)}
              >
                <CupSoda size={27} strokeWidth={1.65} aria-hidden="true" />
                <span className="milk-tea-card-kind">{drink.kind}</span>
                <strong>{drink.name}</strong>
                <span>{format(drink.priceCents)}</span>
              </button>
            ))}
          </div>
          {!invalidBudget && candidates.length === 0 && (
            <p className="milk-tea-empty">没有符合条件的饮品。可以放宽糖度、冰量或预算。</p>
          )}
        </section>
        <section className="milk-tea-recipe" aria-label="这一杯">
          <h2>这一杯</h2>
          {recipe && selected && draft.selection ? (
            <>
              <h3>{recipe.name}</h3>
              {(['sugar', 'ice'] as const).map((key) => (
                <fieldset key={key}>
                  <legend>{key === 'sugar' ? '糖度' : '冰量'}</legend>
                  <div className="milk-tea-options">
                    {selected[key].map((value) => (
                      <label key={value}>
                        <input
                          type="radio"
                          name={`${milkTeaId}-${key}`}
                          checked={draft.selection?.[key] === value}
                          onChange={() => adjustRecipe({ [key]: value })}
                        />
                        {value}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
              <fieldset>
                <legend>加料</legend>
                {selected.toppings.length ? (
                  <div className="milk-tea-options">
                    {selected.toppings.map((topping) => {
                      const current = draft.selection?.toppings ?? [];
                      const included = current.includes(topping.id);
                      return (
                        <label key={topping.id}>
                          <input
                            type="checkbox"
                            checked={included}
                            onChange={() =>
                              adjustRecipe({
                                toppings: included
                                  ? current.filter((id) => id !== topping.id)
                                  : [...current, topping.id],
                              })
                            }
                          />
                          {topping.name} <small>+{format(topping.priceCents)}</small>
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <p>这款饮品没有可选配料。</p>
                )}
              </fieldset>
              <div className="milk-tea-total">
                <span>合计</span>
                <strong>{format(recipe.totalCents)}</strong>
              </div>
              {overBudget && <p role="status">超过当前预算，可减少加料或调整预算。</p>}
              <button
                type="button"
                className="milk-tea-favorite"
                disabled={
                  Boolean(overBudget || favorite || invalidBudget) ||
                  draft.recipes.length >= MAX_RECIPES
                }
                onClick={() =>
                  setDraft((current) => ({ ...current, recipes: [recipe, ...current.recipes] }))
                }
              >
                <Bookmark size={16} aria-hidden="true" />{' '}
                {favorite ? '已收藏这份配方' : '收藏这份配方'}
              </button>
              {draft.recipes.length >= MAX_RECIPES && !favorite && (
                <p>收藏已满，请先移除一份配方。</p>
              )}
            </>
          ) : (
            <div className="milk-tea-empty-cup">
              <CupSoda size={48} strokeWidth={1.3} aria-hidden="true" />
              <p>先从菜单选一款，再配糖度、冰量和加料。</p>
            </div>
          )}
        </section>
      </div>
      <section className="milk-tea-collection" aria-label="收藏配方">
        <h2>收藏配方</h2>
        {draft.recipes.length ? (
          <ul>
            {draft.recipes.map((item) => (
              <li key={recipeKey(item)}>
                <div>
                  <strong>{item.name}</strong>
                  <p>{[item.sugar, item.ice, ...item.additions].join(' · ')}</p>
                </div>
                <span>{format(item.totalCents)}</span>
                <button
                  type="button"
                  aria-label={`移除 ${item.name} ${item.sugar} ${item.ice}`}
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      recipes: current.recipes.filter(
                        (previous) => recipeKey(previous) !== recipeKey(item),
                      ),
                    }))
                  }
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>这里会保留收藏时的搭配和价格。</p>
        )}
      </section>
      <section className="milk-tea-source" aria-label="菜单来源">
        <h2>菜单来源</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void connect(endpoint);
          }}
        >
          <label>
            菜单 API 地址
            <input
              placeholder="https://example.com/menu.json"
              inputMode="url"
              maxLength={1024}
              value={endpoint}
              disabled={connecting}
              onChange={(event) => {
                setEndpoint(event.target.value);
                setSourceError('');
              }}
            />
          </label>
          <button type="submit" disabled={connecting || !endpoint.trim()}>
            <Link size={15} aria-hidden="true" /> 连接菜单 API
          </button>
          {draft.menu && (
            <button
              type="button"
              disabled={connecting}
              onClick={() => {
                setSourceError('');
                resetMenu(null);
              }}
            >
              切回示例
            </button>
          )}
        </form>
        {connecting && <p role="status">正在连接菜单 API…</p>}
        {sourceError && (
          <p className="milk-tea-source-error" role="alert">
            {sourceError}
            <button type="button" onClick={() => void connect(endpoint)}>
              <RotateCcw size={15} aria-hidden="true" /> 重试连接
            </button>
          </p>
        )}
        <details>
          <summary>查看接口格式</summary>
          <p>使用允许跨域读取的 JSON 接口，金额用分表示。连接失败时保留当前菜单。</p>
          <code>
            {
              '{"name":"自带菜单","drinks":[{"id":"a","name":"桂花乌龙","kind":"纯茶","priceCents":1200,"sugar":["无糖"],"ice":["少冰"],"toppings":[{"id":"b","name":"茉莉冻","priceCents":200}]}]}'
            }
          </code>
        </details>
      </section>
    </>
  );
}
