import { Download, Plus, ReceiptText, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import { quoteAppId } from './manifest';
import {
  decodeQuote,
  draftFromQuote,
  MAX_CUSTOMER,
  MAX_ITEMS,
  MAX_NOTE,
  MAX_SERVICE,
  MAX_TITLE,
  MAX_UNIT,
  newQuoteItem,
  quoteAmount,
  quoteTotal,
  reviewQuote,
  type DraftItem,
  type Quote,
  type QuoteDraft,
} from './quote';
import { quoteDocument, quoteFileName } from './quoteDocument';
import './quote.css';

type QuoteState = ReturnType<typeof useOfficialAppState<Quote>>;

const textFields = [
  { key: 'title', label: '报价标题', max: MAX_TITLE },
  { key: 'customer', label: '客户名称', max: MAX_CUSTOMER },
  { key: 'scope', label: '服务范围', max: MAX_NOTE, rows: 3, hint: '交付内容、工期或服务边界' },
  {
    key: 'terms',
    label: '商务条款',
    max: MAX_NOTE,
    rows: 2,
    hint: '付款方式、报价有效期等（选填）',
  },
] as const;

const lineFields = [
  { key: 'service', label: '服务名称', max: MAX_SERVICE },
  { key: 'unit', label: '计量单位', max: MAX_UNIT },
  { key: 'quantity', label: '数量', inputMode: 'numeric' },
  { key: 'unitPrice', label: '单价（元）', inputMode: 'decimal' },
] as const;

export default function App() {
  const state = useOfficialAppState(quoteAppId, decodeQuote);
  return (
    <div className="quote-app">
      {state.data && state.scopeKey !== null ? (
        <QuoteEditor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <div className="quote-start">
          <ReceiptText size={27} aria-hidden="true" />
          <h1>方案报价生成器</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问报价。' : '正在加载已保存的报价。'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function QuoteEditor({ initial, state }: { initial: Quote; state: QuoteState }) {
  const [draft, setDraft] = useState<QuoteDraft>(() => draftFromQuote(initial));
  const [attempted, setAttempted] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const previewId = useId();
  const validationId = useId();
  const { quote, errors, valid } = reviewQuote(draft);
  const source = quoteDocument(quote);
  const busy = state.status === 'loading' || state.status === 'saving';
  const showValidation = attempted && !valid;
  const currentSaved =
    !!state.revision && valid && JSON.stringify(quote) === JSON.stringify(state.data);
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';

  function editItem(id: string, key: keyof Omit<DraftItem, 'id'>, value: string) {
    setDraft((previous) => ({
      ...previous,
      items: previous.items.map((item) => (item.id === id ? { ...item, [key]: value } : item)),
    }));
  }

  function submit() {
    setAttempted(true);
    if (!valid) return;
    setReloaded(false);
    void state.save(quote);
  }

  function exportQuote() {
    setAttempted(true);
    if (valid)
      saveBlobDownload(
        new Blob([source], { type: 'text/html;charset=utf-8' }),
        quoteFileName(quote.title),
      );
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  return (
    <>
      <header className="quote-toolbar">
        <div className="quote-toolbar-title">
          <ReceiptText size={24} aria-hidden="true" />
          <div>
            <h1>方案报价生成器</h1>
            <p role="status">
              {state.status === 'saving'
                ? '正在保存…'
                : state.status === 'loading'
                  ? '正在加载…'
                  : currentSaved
                    ? '报价已保存'
                    : '有未保存的编辑'}
            </p>
          </div>
        </div>
        <div className="quote-toolbar-actions">
          <a href={'#' + previewId} className="quote-preview-link">
            查看预览
          </a>
          <button type="button" onClick={exportQuote}>
            <Download size={15} aria-hidden="true" /> 导出 HTML
          </button>
          <button
            type="button"
            className="quote-save"
            disabled={busy || needsReload || currentSaved}
            onClick={submit}
          >
            <Save size={15} aria-hidden="true" /> 保存报价
          </button>
        </div>
      </header>
      <div className="quote-layout">
        <form
          className="quote-editor"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && !needsReload && !currentSaved) submit();
          }}
        >
          {state.error && (
            <div role="alert" className="quote-alert">
              <p>{state.error.message}</p>
              {needsReload && (
                <button type="button" onClick={() => void reloadVersion()}>
                  <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
                </button>
              )}
            </div>
          )}
          {reloaded && (
            <div className="quote-reloaded">
              <p role="status">已加载最新版本，当前编辑已保留。</p>
              <button
                type="button"
                onClick={() => {
                  if (state.data) setDraft(draftFromQuote(state.data));
                  setAttempted(false);
                  setReloaded(false);
                }}
              >
                采用已保存的报价
              </button>
            </div>
          )}
          {showValidation && (
            <ul role="alert" className="quote-alert quote-validation" id={validationId}>
              {Object.entries(errors).map(([field, message]) => (
                <li key={field}>{message}</li>
              ))}
            </ul>
          )}
          <section className="quote-details">
            <h2>客户与范围</h2>
            <div className="quote-details-fields">
              {textFields.map((field) => {
                const props = {
                  value: draft[field.key],
                  maxLength: field.max,
                  'aria-invalid': showValidation && errors[field.key] ? true : undefined,
                  'aria-describedby':
                    showValidation && errors[field.key] ? validationId : undefined,
                };
                return (
                  <label key={field.key}>
                    <span>{field.label}</span>
                    {'rows' in field ? (
                      <textarea
                        {...props}
                        rows={field.rows}
                        placeholder={field.hint}
                        onChange={(event) =>
                          setDraft({ ...draft, [field.key]: event.currentTarget.value })
                        }
                      />
                    ) : (
                      <input
                        {...props}
                        onChange={(event) =>
                          setDraft({ ...draft, [field.key]: event.currentTarget.value })
                        }
                      />
                    )}
                  </label>
                );
              })}
            </div>
          </section>
          <section className="quote-lines">
            <div className="quote-section-heading">
              <h2>服务明细</h2>
              <button
                type="button"
                disabled={draft.items.length >= MAX_ITEMS}
                onClick={() => setDraft({ ...draft, items: [...draft.items, newQuoteItem()] })}
              >
                <Plus size={15} aria-hidden="true" /> 添加服务项
              </button>
            </div>
            {draft.items.length === MAX_ITEMS && <p>一张报价最多可添加 {MAX_ITEMS} 项服务。</p>}
            {draft.items.map((item, index) => (
              <fieldset key={item.id} className="quote-line">
                <legend>服务项 {index + 1}</legend>
                <button
                  type="button"
                  className="quote-remove"
                  aria-label={'移除服务项 ' + (index + 1)}
                  title="移除服务项"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      items: draft.items.filter((entry) => entry.id !== item.id),
                    })
                  }
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
                {lineFields.map((field) => {
                  const invalid = showValidation && !!errors[item.id + ':' + field.key];
                  return (
                    <label key={field.key} className={'quote-line-' + field.key}>
                      <span>{field.label}</span>
                      <input
                        aria-label={field.label + ' ' + (index + 1)}
                        aria-invalid={invalid || undefined}
                        aria-describedby={invalid ? validationId : undefined}
                        inputMode={'inputMode' in field ? field.inputMode : undefined}
                        maxLength={'max' in field ? field.max : undefined}
                        value={item[field.key]}
                        onChange={(event) =>
                          editItem(item.id, field.key, event.currentTarget.value)
                        }
                      />
                    </label>
                  );
                })}
              </fieldset>
            ))}
            {!draft.items.length && <p>添加服务项以填写数量和单价。</p>}
          </section>
        </form>
        <section className="quote-preview" id={previewId} aria-label="报价预览">
          <div className="quote-section-heading quote-preview-heading">
            <h2>报价单预览</h2>
            <p>
              合计 <strong>{quoteAmount(quoteTotal(quote))}</strong>
            </p>
          </div>
          {!valid && <p className="quote-preview-hint">预览仅计入已填完整的服务项。</p>}
          <iframe title="报价单预览" className="quote-paper" sandbox="" srcDoc={source} />
        </section>
      </div>
    </>
  );
}
