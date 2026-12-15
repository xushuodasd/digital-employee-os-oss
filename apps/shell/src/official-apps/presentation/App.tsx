import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';
import { ArrowDown, ArrowUp, Download, FilePlus2, Presentation, Save, Trash2 } from 'lucide-react';
import {
  api,
  ApiError,
  type ApiDeck,
  type ApiDeckInput,
  type ApiDeckSlide,
  type ApiDeckSummary,
} from '../../api/client';
import { isCurrentAccountSession, useSessionStore } from '../../session/sessionStore';
import { newId } from '../../shell/id';
import { generateDraft, MAX_MATERIAL_LENGTH, MAX_SLIDES } from './draft';
import { PRESENTATION_THEMES } from './themes';
import './presentation.css';

const LAYOUTS: Record<string, string> = {
  cover: '封面',
  content: '正文',
  chart: '图表',
  list: '列表',
};

type Identity = { id: string; orgId: string };
type DocumentState = { input: ApiDeckInput; saved?: ApiDeckSummary; dirty: boolean };

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : '请求失败，请稍后重试。';
}

function inputOf(deck: ApiDeck): ApiDeckInput {
  return {
    title: deck.title,
    theme: deck.theme,
    slides: (deck.slides ?? []).map((slide) => ({ ...slide, bullets: slide.bullets ?? [] })),
  };
}

function summaryOf({ slides: _slides, ...summary }: ApiDeck): ApiDeckSummary {
  return summary;
}

function decodeSaveReceipt(
  receipt: ApiDeck | undefined,
  submitted: ApiDeckInput,
  previous?: ApiDeckSummary,
) {
  const slides = receipt?.slides ?? [];
  if (
    !receipt ||
    typeof receipt.id !== 'string' ||
    !receipt.id.trim() ||
    (previous && receipt.id !== previous.id) ||
    !Number.isSafeInteger(receipt.version) ||
    receipt.version <= (previous?.version ?? 0) ||
    receipt.title !== submitted.title ||
    receipt.theme !== submitted.theme ||
    receipt.slideCount !== submitted.slides.length ||
    !Array.isArray(slides) ||
    slides.length !== receipt.slideCount ||
    slides.some(
      (slide) =>
        !slide ||
        typeof slide.id !== 'string' ||
        !slide.id ||
        typeof slide.title !== 'string' ||
        (slide.bullets != null &&
          (!Array.isArray(slide.bullets) ||
            slide.bullets.some((bullet) => typeof bullet !== 'string'))) ||
        (slide.notes !== undefined && typeof slide.notes !== 'string') ||
        (slide.layout !== undefined && typeof slide.layout !== 'string'),
    )
  ) {
    throw new Error('无法确认服务端保存结果，请重试。');
  }
  return { input: inputOf(receipt), saved: summaryOf(receipt), dirty: false };
}

export default function App() {
  const status = useSessionStore((session) => session.status);
  const token = useSessionStore((session) => session.token);
  const user = useSessionStore((session) => session.user);
  if (status !== 'signedIn' || !token || !user) {
    return <div className="presentation-app presentation-signin">登录后即可打开演示文稿。</div>;
  }
  return (
    <PresentationApp
      key={JSON.stringify([user.orgId, user.id, token])}
      token={token}
      userId={user.id}
      orgId={user.orgId}
    />
  );
}

function PresentationApp({
  token,
  userId,
  orgId,
}: {
  token: string;
  userId: string;
  orgId: string;
}) {
  const [decks, setDecks] = useState<ApiDeckSummary[]>([]);
  const [listing, setListing] = useState(true);
  const [listError, setListError] = useState('');
  const [document, setDocument] = useState<DocumentState | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [sourceMode, setSourceMode] = useState(true);
  const [topic, setTopic] = useState('');
  const [materials, setMaterials] = useState('');
  const [busy, setBusy] = useState<'opening' | 'saving' | 'exporting'>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [versionConflict, setVersionConflict] = useState(false);
  const mounted = useRef(false);
  const listRequest = useRef(0);
  const sessionAbort = useRef<AbortController | null>(null);
  const pendingCreate = useRef<{ payload: string; key: string } | null>(null);

  const account: Identity = { id: userId, orgId };
  const isActive = () => mounted.current && isCurrentAccountSession(token, account);

  const reportFailure = (label: string, failure: unknown) => {
    if (!isActive()) return;
    if (failure instanceof ApiError && failure.status === 401) {
      useSessionStore.getState().signOut('登录已过期，请重新登录');
      return;
    }
    setError(`${label}：${messageOf(failure)}`);
  };

  const loadDecks = useCallback(async () => {
    const request = ++listRequest.current;
    const isLatest = () =>
      mounted.current &&
      listRequest.current === request &&
      isCurrentAccountSession(token, { id: userId, orgId });
    setListing(true);
    setListError('');
    try {
      const { items } = await api.decks(token, orgId, 100, sessionAbort.current?.signal);
      if (!isLatest()) return;
      // A create or update can finish before the library request returns.
      setDecks((current) => {
        const fetchedById = new Map(items.map((item) => [item.id, item]));
        const recent = current.filter(
          (item) => item.version > (fetchedById.get(item.id)?.version ?? 0),
        );
        const recentIds = new Set(recent.map((item) => item.id));
        return [...recent, ...items.filter((item) => !recentIds.has(item.id))];
      });
    } catch (failure) {
      if (!isLatest()) return;
      if (failure instanceof ApiError && failure.status === 401) {
        useSessionStore.getState().signOut('登录已过期，请重新登录');
      } else {
        setListError(messageOf(failure));
      }
    } finally {
      if (isLatest()) setListing(false);
    }
  }, [token, orgId, userId]);

  useEffect(() => {
    const controller = new AbortController();
    sessionAbort.current = controller;
    mounted.current = true;
    void loadDecks();
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [loadDecks]);

  const deck = document?.input;
  const slides = deck?.slides ?? [];
  const selectedIndex = slides.findIndex((slide) => slide.id === selectedId);
  const selected = slides[selectedIndex];

  function showDeck(input: ApiDeckInput, saved?: ApiDeckSummary) {
    pendingCreate.current = null;
    setVersionConflict(false);
    setDocument({ input, saved, dirty: !saved });
    setSelectedId(input.slides[0]?.id ?? '');
    setSourceMode(false);
  }

  function discardAllowed() {
    return !document?.dirty || window.confirm('当前文稿有未保存的修改。继续并放弃这些修改？');
  }

  function buildDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setNotice('');
    try {
      const draft = generateDraft(topic, materials);
      if (discardAllowed()) showDeck(draft);
    } catch (failure) {
      setError(messageOf(failure));
    }
  }

  async function openDeck(id: string) {
    if (!id || busy || !discardAllowed()) return;
    setBusy('opening');
    setError('');
    setNotice('');
    try {
      const opened = await api.deck(token, orgId, id, sessionAbort.current?.signal);
      if (isActive()) showDeck(inputOf(opened), summaryOf(opened));
    } catch (failure) {
      reportFailure('打开失败', failure);
    } finally {
      if (isActive()) setBusy(undefined);
    }
  }

  function changeDeck(patch: Partial<ApiDeckInput>) {
    setDocument((current) =>
      current ? { ...current, input: { ...current.input, ...patch }, dirty: true } : current,
    );
    setNotice('');
  }

  function editPage(patch: Partial<ApiDeckSlide>) {
    changeDeck({
      slides: slides.map((slide) => (slide.id === selectedId ? { ...slide, ...patch } : slide)),
    });
  }

  function movePage(step: -1 | 1) {
    const next = selectedIndex + step;
    if (!selected || next < 0 || next >= slides.length) return;
    const reordered = [...slides];
    reordered.splice(selectedIndex, 1);
    reordered.splice(next, 0, selected);
    changeDeck({ slides: reordered });
  }

  function addPage() {
    if (slides.length >= MAX_SLIDES) return;
    const slide: ApiDeckSlide = { id: newId(), title: '', bullets: [], layout: 'content' };
    changeDeck({ slides: [...slides, slide] });
    setSelectedId(slide.id);
  }

  function removePage() {
    if (!selected || slides.length <= 1) return;
    const remaining = slides.filter((slide) => slide.id !== selectedId);
    changeDeck({ slides: remaining });
    setSelectedId(remaining[Math.min(selectedIndex, remaining.length - 1)]?.id ?? '');
  }

  async function saveDeck() {
    if (!document?.dirty || busy || versionConflict) return;
    setError('');
    setNotice('');
    const title = document.input.title.trim();
    if (!title) {
      setError('请输入文稿标题再保存。');
      return;
    }
    const nextDeck = {
      ...document.input,
      title,
      slides: document.input.slides.map((slide) => ({
        ...slide,
        title: slide.title.trim(),
        bullets: slide.bullets.map((bullet) => bullet.trim()).filter(Boolean),
      })),
    };
    if (
      nextDeck.slides.some(
        (slide) =>
          slide.bullets.length > 12 || slide.bullets.some((bullet) => [...bullet].length > 300),
      )
    ) {
      setError('每页最多可保存 12 条要点，每条最多 300 字。请拆分到更多页面。');
      return;
    }
    setBusy('saving');
    try {
      const signal = sessionAbort.current?.signal;
      let saved: ApiDeck;
      if (document.saved) {
        saved = await api.updateDeck(
          token,
          orgId,
          document.saved.id,
          nextDeck,
          document.saved.version,
          signal,
        );
      } else {
        const payload = JSON.stringify(nextDeck);
        if (pendingCreate.current?.payload !== payload) {
          pendingCreate.current = { payload, key: newId() };
        }
        saved = await api.createDeck(token, orgId, nextDeck, pendingCreate.current.key, signal);
      }
      if (signal?.aborted || !isActive()) return;
      const savedDocument = decodeSaveReceipt(saved, nextDeck, document.saved);
      pendingCreate.current = null;
      const summary = savedDocument.saved;
      setDocument(savedDocument);
      setDecks((current) => [summary, ...current.filter((item) => item.id !== summary.id)]);
    } catch (failure) {
      if (isActive() && failure instanceof ApiError && failure.status === 412) {
        setVersionConflict(true);
        return;
      }
      reportFailure('保存失败', failure);
    } finally {
      if (isActive()) setBusy(undefined);
    }
  }

  async function exportPptx() {
    if (!deck || !slides.length || busy) return;
    setError('');
    setNotice('');
    setBusy('exporting');
    try {
      const { downloadDeck } = await import('./deckExport');
      if (!isActive()) return;
      const downloaded = await downloadDeck(deck, isActive);
      if (downloaded && isActive()) setNotice('PPTX 已下载。');
    } catch (failure) {
      reportFailure('导出失败', failure);
    } finally {
      if (isActive()) setBusy(undefined);
    }
  }

  return (
    <div className="presentation-app">
      <header className="presentation-topbar">
        <div className="presentation-brand">
          <Presentation size={23} aria-hidden="true" />
          <h1>PPT 生成器</h1>
        </div>
        <div className="presentation-toolbar">
          <select
            aria-label="打开已保存文稿"
            value={sourceMode ? '' : (document?.saved?.id ?? '')}
            disabled={Boolean(busy) || listing || decks.length === 0}
            onChange={(event) => void openDeck(event.target.value)}
          >
            <option value="">
              {listing ? '读取文稿中…' : decks.length ? '打开已保存文稿' : '暂无已保存文稿'}
            </option>
            {decks.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}（{item.slideCount} 页）
              </option>
            ))}
          </select>
          {deck && (
            <button
              type="button"
              onClick={() => {
                setError('');
                setNotice('');
                setSourceMode(!sourceMode);
              }}
              disabled={Boolean(busy)}
            >
              <FilePlus2 size={16} aria-hidden="true" />
              {sourceMode ? '返回文稿' : '新建文稿'}
            </button>
          )}
          {deck && !sourceMode && (
            <>
              <button
                type="button"
                disabled={Boolean(busy) || !slides.length}
                onClick={() => void exportPptx()}
              >
                <Download size={16} aria-hidden="true" />
                {busy === 'exporting' ? '导出中…' : '导出 PPTX'}
              </button>
              <button
                type="button"
                className="presentation-primary"
                disabled={Boolean(busy) || !document.dirty || versionConflict}
                onClick={() => void saveDeck()}
              >
                <Save size={16} aria-hidden="true" />
                {busy === 'saving' ? '保存中…' : '保存'}
              </button>
              <div className="presentation-status" role="status">
                <span>
                  {document.dirty ? '有未保存的修改' : `已保存 v${document.saved?.version}`}
                </span>
                {notice && <span>{notice}</span>}
              </div>
            </>
          )}
        </div>
      </header>

      {listError && (
        <div className="presentation-feedback presentation-error" role="alert">
          <span>读取文稿列表失败：{listError}</span>
          <button type="button" onClick={() => void loadDecks()}>
            重试
          </button>
        </div>
      )}
      {versionConflict && !sourceMode && document?.saved && (
        <div className="presentation-feedback presentation-error" role="alert">
          <span>该文稿已在其他会话中保存。你的编辑仍在这里，也可以先导出。</span>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => void openDeck(document.saved?.id ?? '')}
          >
            重新载入已保存版本
          </button>
        </div>
      )}
      {error && (
        <p className="presentation-feedback presentation-error" role="alert">
          {error}
        </p>
      )}
      {busy === 'opening' && (
        <p className="presentation-feedback" role="status">
          正在打开文稿…
        </p>
      )}

      {sourceMode ? (
        <main className="presentation-source">
          <form onSubmit={buildDraft}>
            <h2>从汇报材料生成初稿</h2>
            <label>
              汇报主题
              <input
                value={topic}
                maxLength={120}
                onChange={(event) => setTopic(event.target.value)}
              />
            </label>
            <label>
              汇报材料
              <textarea
                rows={7}
                value={materials}
                maxLength={MAX_MATERIAL_LENGTH}
                aria-describedby="presentation-material-help"
                onChange={(event) => setMaterials(event.target.value)}
              />
            </label>
            <p id="presentation-material-help">
              粘贴实际进展、已核实的数据和下一步安排。可用「主要论点：」「证据：」「行动项：」标注段落。
            </p>
            <button type="submit" className="presentation-primary" disabled={Boolean(busy)}>
              生成初稿
            </button>
          </form>
        </main>
      ) : (
        deck && (
          <main className="presentation-workbench">
            <section className="presentation-pages" aria-label="页序">
              <div className="presentation-section-title">
                <h2>页面</h2>
                <span>{slides.length} 页</span>
              </div>
              <nav aria-label="页面列表">
                {slides.map((slide, index) => (
                  <button
                    type="button"
                    key={slide.id}
                    aria-current={selectedId === slide.id ? 'page' : undefined}
                    onClick={() => setSelectedId(slide.id)}
                  >
                    <span>{String(index + 1).padStart(2, '0')}</span>
                    <strong>{slide.title || '未命名页面'}</strong>
                  </button>
                ))}
              </nav>
              <button
                type="button"
                disabled={Boolean(busy) || slides.length >= MAX_SLIDES}
                onClick={addPage}
              >
                <FilePlus2 size={16} aria-hidden="true" />
                添加页面
              </button>
            </section>

            <section className="presentation-preview" aria-label="页面预览">
              {selected ? (
                <>
                  <div className="presentation-section-title">
                    <h2>预览</h2>
                    <span className="presentation-preview-ratio">16:9</span>
                  </div>
                  <SlidePreview deck={deck} slide={selected} index={selectedIndex} />
                </>
              ) : (
                <p className="presentation-empty">文稿还没有页面。添加一页开始编辑。</p>
              )}
            </section>

            <section className="presentation-inspector" aria-label="文稿和页面编辑">
              <div className="presentation-section-title">
                <h2>编辑</h2>
              </div>
              <fieldset disabled={Boolean(busy)}>
                <label>
                  文稿标题
                  <input
                    value={deck.title}
                    maxLength={120}
                    onChange={(event) => changeDeck({ title: event.target.value })}
                  />
                </label>
                <label>
                  文稿主题
                  <select
                    value={deck.theme}
                    onChange={(event) => {
                      const theme = event.target.value;
                      if (theme === 'default' || theme === 'dark' || theme === 'minimal')
                        changeDeck({ theme });
                    }}
                  >
                    {Object.entries(PRESENTATION_THEMES).map(([theme, palette]) => (
                      <option key={theme} value={theme}>
                        {palette.name}
                      </option>
                    ))}
                  </select>
                </label>
                {selected && (
                  <div className="presentation-edit-page">
                    <label>
                      页面标题
                      <input
                        value={selected.title}
                        maxLength={200}
                        onChange={(event) => editPage({ title: event.target.value })}
                      />
                    </label>
                    <label>
                      页面要点
                      <textarea
                        rows={5}
                        value={selected.bullets.join('\n')}
                        aria-describedby="presentation-bullets-help"
                        onChange={(event) => editPage({ bullets: event.target.value.split('\n') })}
                      />
                    </label>
                    <p id="presentation-bullets-help">每行一条，最多 12 条。</p>
                    <label>
                      页面备注
                      <textarea
                        rows={2}
                        value={selected.notes ?? ''}
                        maxLength={1000}
                        onChange={(event) => editPage({ notes: event.target.value })}
                      />
                    </label>
                    <label>
                      页面版式
                      <select
                        value={selected.layout ?? 'content'}
                        onChange={(event) => editPage({ layout: event.target.value })}
                      >
                        {selected.layout && !(selected.layout in LAYOUTS) && (
                          <option value={selected.layout}>{selected.layout}</option>
                        )}
                        {Object.entries(LAYOUTS).map(([layout, name]) => (
                          <option key={layout} value={layout}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="presentation-page-actions">
                      <button
                        type="button"
                        disabled={selectedIndex === 0}
                        onClick={() => movePage(-1)}
                        aria-label="上移本页"
                      >
                        <ArrowUp size={16} aria-hidden="true" /> 上移
                      </button>
                      <button
                        type="button"
                        disabled={selectedIndex === slides.length - 1}
                        onClick={() => movePage(1)}
                        aria-label="下移本页"
                      >
                        <ArrowDown size={16} aria-hidden="true" /> 下移
                      </button>
                      <button
                        type="button"
                        disabled={slides.length <= 1}
                        onClick={removePage}
                        aria-label="删除本页"
                      >
                        <Trash2 size={16} aria-hidden="true" /> 删除
                      </button>
                    </div>
                  </div>
                )}
              </fieldset>
            </section>
          </main>
        )
      )}
    </div>
  );
}

function SlidePreview({
  deck,
  slide,
  index,
}: {
  deck: ApiDeckInput;
  slide: ApiDeckSlide;
  index: number;
}) {
  const palette = PRESENTATION_THEMES[deck.theme];
  const style = {
    '--preview-paper': `#${palette.background}`,
    '--preview-title': `#${palette.title}`,
    '--preview-body': `#${palette.text}`,
    '--preview-muted': `#${palette.muted}`,
    '--preview-mark': `#${palette.accent}`,
  } as CSSProperties;
  const points = slide.bullets.filter((point) => point.trim());
  return (
    <article className="presentation-slide" data-cover={slide.layout === 'cover'} style={style}>
      <div className="presentation-slide-body">
        <h3>{slide.title.trim() || `第 ${index + 1} 页`}</h3>
        {points.length > 0 && (
          <ul>
            {points.map((point, i) => (
              <li key={i}>{point}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="presentation-slide-foot">
        <span>{deck.title}</span>
        <span>
          {index + 1} / {deck.slides.length}
        </span>
      </div>
    </article>
  );
}
