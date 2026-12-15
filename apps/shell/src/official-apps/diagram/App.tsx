import {
  Download,
  FileText,
  Link2,
  Minus,
  Network,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import {
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  addLinkTo,
  addNodeTo,
  ARROW_STEP,
  canvasSize,
  decodeDiagram,
  linkPath,
  MAX_LABEL,
  MAX_LINKS,
  MAX_NODES,
  MAX_SOURCE,
  MAX_TITLE,
  moveNodeBy,
  moveNodeTo,
  NODE_HEIGHT,
  NODE_WIDTH,
  nodeTextLines,
  parseDescription,
  removeNodeFrom,
  reviewDiagram,
  type Diagram,
  type DiagramNode,
} from './diagram';
import { diagramFileName, diagramSvg } from './diagramDocument';
import { diagramAppId } from './manifest';
import './diagram.css';

type DiagramState = ReturnType<typeof useOfficialAppState<Diagram>>;
type Feedback = { kind: 'success' | 'error'; messages: string[]; warnings: string[] };
type Drag = {
  nodeId: string;
  pointerId: number;
  clientX: number;
  clientY: number;
  originX: number;
  originY: number;
  scale: number;
};

const sampleDescription = [
  '访客 → 身份校验',
  '身份校验 -> 门禁授权',
  '身份校验 -> 人工复核',
  '人工复核 -> 门禁授权',
  '门禁授权 -> 通行记录',
].join('\n');

function displayLabel(node: DiagramNode) {
  return node.label.trim() || '未命名节点';
}

export default function App() {
  const state = useOfficialAppState(diagramAppId, decodeDiagram);
  return (
    <div className="diagram-app">
      {state.data && state.scopeKey !== null ? (
        <DiagramEditor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <div className="diagram-boot">
          <Network size={30} aria-hidden="true" />
          <h1>架构流程图生成器</h1>
          {state.error ? (
            <div role="alert" className="diagram-boot-error">
              <p>{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </div>
          ) : (
            <p role="status">
              {state.status === 'unavailable'
                ? '当前账号无法访问架构图。'
                : '正在读取已保存的架构图…'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function DiagramEditor({ initial, state }: { initial: Diagram; state: DiagramState }) {
  const [draft, setDraft] = useState<Diagram>(initial);
  const [description, setDescription] = useState(initial.source);
  const [selectedId, setSelectedId] = useState<string | null>(initial.nodes[0]?.id ?? null);
  const [newLabel, setNewLabel] = useState('');
  const [nodeError, setNodeError] = useState('');
  const [linkFrom, setLinkFrom] = useState('');
  const [linkTo, setLinkTo] = useState('');
  const [linkError, setLinkError] = useState('');
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [actionErrors, setActionErrors] = useState<string[]>([]);
  const [reloaded, setReloaded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const drag = useRef<Drag | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const newLabelRef = useRef<HTMLInputElement>(null);
  const rawId = useId();
  const suffix = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const markerId = `diagram-arrow-${suffix}`;
  const gridId = `diagram-grid-${suffix}`;

  const bounds = canvasSize(draft.nodes);
  const nodeById = new Map(draft.nodes.map((node) => [node.id, node]));
  const selectedNode = selectedId ? nodeById.get(selectedId) : undefined;
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.kind === 'decode' || state.error?.phase === 'load';
  const statusText =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : dirty
          ? '有未保存的编辑'
          : (state.revision ?? 0) > 0
            ? '架构图已保存'
            : '尚未保存';

  function changeDescription(value: string) {
    setDescription(value);
    setDraft((current) => ({ ...current, source: value }));
    setFeedback(null);
    setActionErrors([]);
  }

  function loadSample() {
    setFeedback(null);
    changeDescription(sampleDescription);
  }

  function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = parseDescription(description);
    if (!result.ok) {
      setFeedback({ kind: 'error', messages: result.errors, warnings: [] });
      return;
    }
    setDraft((current) => ({
      ...current,
      source: description,
      nodes: result.nodes,
      links: result.links,
    }));
    setSelectedId(result.nodes[0]?.id ?? null);
    setLinkFrom('');
    setLinkTo('');
    setLinkError('');
    setActionErrors([]);
    setFeedback({
      kind: 'success',
      messages: [`已生成 ${result.nodes.length} 个节点、${result.links.length} 条连线。`],
      warnings: result.warnings,
    });
  }

  function addNode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = addNodeTo(draft, newLabel);
    if (result.error) {
      setNodeError(result.error);
      return;
    }
    setDraft(result.diagram);
    setSelectedId(result.node?.id ?? null);
    setNewLabel('');
    setNodeError('');
    setFeedback(null);
    setActionErrors([]);
  }

  function addLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = addLinkTo(draft, linkFrom, linkTo);
    if (result.error) {
      setLinkError(result.error);
      return;
    }
    setDraft(result.diagram);
    setLinkFrom('');
    setLinkTo('');
    setLinkError('');
    setFeedback(null);
    setActionErrors([]);
  }

  function removeNode(id: string) {
    setDraft((current) => removeNodeFrom(current, id));
    setSelectedId((current) => (current === id ? null : current));
    setLinkFrom((current) => (current === id ? '' : current));
    setLinkTo((current) => (current === id ? '' : current));
    setFeedback(null);
    setActionErrors([]);
  }

  function removeLink(id: string) {
    setDraft((current) => ({
      ...current,
      links: current.links.filter((link) => link.id !== id),
    }));
    setFeedback(null);
    setActionErrors([]);
  }

  function renameNode(id: string, label: string) {
    setDraft((current) => ({
      ...current,
      nodes: current.nodes.map((node) => (node.id === id ? { ...node, label } : node)),
    }));
    setActionErrors([]);
  }

  function checkedDiagram(value: Diagram): { diagram: Diagram | null; errors: string[] } {
    const errors = reviewDiagram(value);
    if (errors.length) return { diagram: null, errors };
    const normalized: Diagram = {
      version: 1,
      title: value.title.trim(),
      source: value.source,
      nodes: value.nodes.map((node) => ({ ...node, label: node.label.trim() })),
      links: value.links.map((link) => ({ ...link })),
    };
    try {
      return {
        diagram: decodeDiagram(normalized as unknown as Record<string, unknown>),
        errors: [],
      };
    } catch (error) {
      return {
        diagram: null,
        errors: [error instanceof Error ? error.message : '架构图内容不完整。'],
      };
    }
  }

  function saveDiagram() {
    const result = checkedDiagram(draft);
    if (!result.diagram) {
      setActionErrors(result.errors);
      return;
    }
    setActionErrors([]);
    setDraft(result.diagram);
    setReloaded(false);
    void state.save(result.diagram);
  }

  function exportDiagram() {
    const result = checkedDiagram(draft);
    if (!result.diagram) {
      setActionErrors(result.errors);
      return;
    }
    setActionErrors([]);
    saveBlobDownload(
      new Blob([diagramSvg(result.diagram)], { type: 'image/svg+xml;charset=utf-8' }),
      diagramFileName(result.diagram.title),
    );
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    setDraft(state.data);
    setDescription(state.data.source);
    setSelectedId(state.data.nodes[0]?.id ?? null);
    setFeedback(null);
    setActionErrors([]);
    setNodeError('');
    setLinkError('');
    setLinkFrom('');
    setLinkTo('');
    setReloaded(false);
  }

  function beginDrag(event: ReactPointerEvent<SVGGElement>, node: DiagramNode) {
    if (event.button !== 0) return;
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const rect = svgRef.current?.getBoundingClientRect();
    drag.current = {
      nodeId: node.id,
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      originX: node.x,
      originY: node.y,
      scale: rect && rect.width > 0 ? bounds.width / rect.width : 1,
    };
    setSelectedId(node.id);
  }

  function dragNode(event: ReactPointerEvent<SVGGElement>) {
    const active = drag.current;
    if (!active) return;
    const x = active.originX + (event.clientX - active.clientX) * active.scale;
    const y = active.originY + (event.clientY - active.clientY) * active.scale;
    setDraft((current) => moveNodeTo(current, active.nodeId, x, y));
  }

  function endDrag(event: ReactPointerEvent<SVGGElement>) {
    const active = drag.current;
    if (!active) return;
    try {
      event.currentTarget.releasePointerCapture?.(active.pointerId);
    } catch {
      // The browser may already have released capture when the pointer left the window.
    }
    drag.current = null;
  }

  function changeZoom(next: number) {
    setZoom(Math.min(2, Math.max(0.35, Math.round(next * 100) / 100)));
  }

  function fitCanvas() {
    const width = canvasRef.current?.clientWidth;
    if (!width) return;
    changeZoom(Math.min(1, (width - 2) / bounds.width));
  }

  function revealControl(target: HTMLTextAreaElement | HTMLInputElement | null) {
    if (!target) return;
    target.focus();
    target.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  }

  function moveWithKeyboard(event: ReactKeyboardEvent<SVGGElement>, node: DiagramNode) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setSelectedId(node.id);
      return;
    }
    let dx = 0;
    let dy = 0;
    switch (event.key) {
      case 'ArrowLeft':
        dx = -1;
        break;
      case 'ArrowRight':
        dx = 1;
        break;
      case 'ArrowUp':
        dy = -1;
        break;
      case 'ArrowDown':
        dy = 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const step = event.shiftKey ? ARROW_STEP * 4 : ARROW_STEP;
    setSelectedId(node.id);
    setDraft((current) => moveNodeBy(current, node.id, dx * step, dy * step));
  }

  return (
    <>
      <header className="diagram-header">
        <div className="diagram-brand">
          <Network size={24} aria-hidden="true" />
          <div>
            <h1>架构流程图生成器</h1>
            <p role="status">{statusText}</p>
          </div>
        </div>
        <label className="diagram-title-field">
          <span>图稿标题</span>
          <input
            value={draft.title}
            maxLength={MAX_TITLE}
            onChange={(event) => {
              setDraft((current) => ({ ...current, title: event.currentTarget.value }));
              setActionErrors([]);
            }}
          />
        </label>
        <div className="diagram-actions">
          <button type="button" onClick={exportDiagram}>
            <Download size={15} aria-hidden="true" /> 导出 SVG
          </button>
          <button
            type="button"
            className="diagram-save"
            disabled={busy || needsReload || !dirty}
            onClick={saveDiagram}
          >
            <Save size={15} aria-hidden="true" /> 保存架构图
          </button>
        </div>
      </header>

      {state.error && (
        <div role="alert" className="diagram-banner">
          <p>{state.error.message}</p>
          {needsReload && (
            <button type="button" onClick={() => void reloadVersion()}>
              <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
            </button>
          )}
        </div>
      )}

      {reloaded && (
        <div className="diagram-banner diagram-banner-ok">
          <p role="status">已加载最新版本，当前编辑已保留。</p>
          <button type="button" onClick={adoptSaved}>
            采用已保存的架构图
          </button>
        </div>
      )}

      {actionErrors.length > 0 && (
        <div role="alert" className="diagram-banner">
          <ul>
            {actionErrors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="diagram-workspace">
        <aside className="diagram-tools" aria-label="生成与添加">
          <section>
            <h2>
              <FileText size={15} aria-hidden="true" /> 从描述生成
            </h2>
            <form onSubmit={generate}>
              <label>
                流程描述
                <textarea
                  ref={descriptionRef}
                  value={description}
                  maxLength={MAX_SOURCE}
                  rows={6}
                  placeholder={'登录页 -> 身份校验\n身份校验 -> 工作台'}
                  onChange={(event) => changeDescription(event.currentTarget.value)}
                />
              </label>
              <p className="diagram-format">
                每行一条连线，可用 <code>-&gt;</code>、<code>→</code> 或 <code>=&gt;</code>
                ；也可以写 <code>A -&gt; B -&gt; C</code>。单独一行会创建一个节点，
                <code>#</code> 开头为注释；相同名称会合并为同一节点。生成会用描述重建当前画布。
              </p>
              <div className="diagram-row">
                <button type="submit" className="diagram-primary">
                  <Network size={15} aria-hidden="true" /> 生成流程图
                </button>
                <button type="button" onClick={loadSample}>
                  载入示例
                </button>
              </div>
            </form>
            {feedback && (
              <div
                role={feedback.kind === 'error' ? 'alert' : 'status'}
                className={'diagram-feedback' + (feedback.kind === 'success' ? ' is-success' : '')}
              >
                <ul>
                  {feedback.messages.map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
                {feedback.warnings.length > 0 && (
                  <ul className="diagram-warnings">
                    {feedback.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>

          <section>
            <h2>
              <Plus size={15} aria-hidden="true" /> 添加节点
            </h2>
            <form onSubmit={addNode}>
              <label>
                新节点名称
                <input
                  ref={newLabelRef}
                  value={newLabel}
                  maxLength={MAX_LABEL}
                  onChange={(event) => {
                    setNewLabel(event.currentTarget.value);
                    setNodeError('');
                  }}
                />
              </label>
              {nodeError && (
                <p role="alert" className="diagram-field-error">
                  {nodeError}
                </p>
              )}
              <button type="submit" disabled={draft.nodes.length >= MAX_NODES}>
                <Plus size={15} aria-hidden="true" /> 添加节点
              </button>
              {draft.nodes.length >= MAX_NODES && (
                <p className="diagram-hint">已达到 {MAX_NODES} 个节点的上限。</p>
              )}
            </form>
          </section>

          <section>
            <h2>
              <Link2 size={15} aria-hidden="true" /> 添加连线
            </h2>
            <form onSubmit={addLink}>
              <label>
                连线起点
                <select
                  value={linkFrom}
                  disabled={draft.nodes.length < 2}
                  onChange={(event) => {
                    setLinkFrom(event.currentTarget.value);
                    setLinkError('');
                  }}
                >
                  <option value="">选择节点</option>
                  {draft.nodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {displayLabel(node)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                连线终点
                <select
                  value={linkTo}
                  disabled={draft.nodes.length < 2}
                  onChange={(event) => {
                    setLinkTo(event.currentTarget.value);
                    setLinkError('');
                  }}
                >
                  <option value="">选择节点</option>
                  {draft.nodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {displayLabel(node)}
                    </option>
                  ))}
                </select>
              </label>
              {linkError && (
                <p role="alert" className="diagram-field-error">
                  {linkError}
                </p>
              )}
              <button
                type="submit"
                disabled={draft.nodes.length < 2 || draft.links.length >= MAX_LINKS}
              >
                <Link2 size={15} aria-hidden="true" /> 添加连线
              </button>
              <p className="diagram-hint">
                {draft.nodes.length < 2
                  ? '至少需要两个节点才能添加连线。'
                  : '两端必须是不同节点，同一方向的连线不能重复。'}
              </p>
              {draft.links.length >= MAX_LINKS && (
                <p className="diagram-hint">已达到 {MAX_LINKS} 条连线的上限。</p>
              )}
            </form>
          </section>
        </aside>

        <section className="diagram-stage" aria-label="架构图画布">
          <div className="diagram-stage-bar">
            <div className="diagram-zoom" role="group" aria-label="画布缩放">
              <button type="button" aria-label="缩小画布" onClick={() => changeZoom(zoom - 0.15)}>
                <Minus size={14} aria-hidden="true" />
              </button>
              <span aria-live="polite">{Math.round(zoom * 100)}%</span>
              <button type="button" aria-label="放大画布" onClick={() => changeZoom(zoom + 0.15)}>
                <Plus size={14} aria-hidden="true" />
              </button>
              <button type="button" onClick={fitCanvas}>
                适应宽度
              </button>
            </div>
          </div>
          <div className="diagram-canvas" ref={canvasRef}>
            <svg
              ref={svgRef}
              viewBox={`0 0 ${bounds.width} ${bounds.height}`}
              style={{ width: Math.round(bounds.width * zoom) }}
              role="group"
              aria-label="可编辑流程图画布"
            >
              <defs>
                <pattern id={gridId} width={32} height={32} patternUnits="userSpaceOnUse">
                  <path d="M 32 0 L 0 0 0 32" fill="none" stroke="#dce8eb" strokeWidth={1} />
                </pattern>
                <marker
                  id={markerId}
                  viewBox="0 0 10 10"
                  refX={9}
                  refY={5}
                  markerWidth={7}
                  markerHeight={7}
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 Z" fill="#5b747c" />
                </marker>
              </defs>
              <rect width={bounds.width} height={bounds.height} fill={`url(#${gridId})`} />
              {draft.links.map((link) => {
                const from = nodeById.get(link.from);
                const to = nodeById.get(link.to);
                if (!from || !to) return null;
                return (
                  <path
                    key={link.id}
                    className="diagram-wire"
                    d={linkPath(from, to)}
                    markerEnd={`url(#${markerId})`}
                  />
                );
              })}
              {draft.nodes.map((node) => {
                const lines = nodeTextLines(node.label);
                const startY = NODE_HEIGHT / 2 - ((lines.length - 1) * 16) / 2;
                return (
                  <g
                    key={node.id}
                    className={'diagram-node' + (node.id === selectedId ? ' is-selected' : '')}
                    transform={`translate(${node.x} ${node.y})`}
                    role="button"
                    tabIndex={0}
                    aria-pressed={node.id === selectedId}
                    aria-label={`节点 ${displayLabel(node)}，位置 ${node.x}, ${node.y}，方向键移动`}
                    onPointerDown={(event) => beginDrag(event, node)}
                    onPointerMove={dragNode}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    onKeyDown={(event) => moveWithKeyboard(event, node)}
                    onClick={() => setSelectedId(node.id)}
                  >
                    <rect
                      className="diagram-node-box"
                      width={NODE_WIDTH}
                      height={NODE_HEIGHT}
                      rx={10}
                    />
                    <rect
                      className="diagram-node-tab"
                      x={8}
                      y={12}
                      width={4}
                      height={NODE_HEIGHT - 24}
                      rx={2}
                    />
                    <text className="diagram-node-label" textAnchor="middle">
                      {lines.map((line, index) => (
                        <tspan key={index} x={NODE_WIDTH / 2} y={startY + index * 16}>
                          {line}
                        </tspan>
                      ))}
                    </text>
                  </g>
                );
              })}
            </svg>
            {!draft.nodes.length && (
              <div className="diagram-empty">
                <Network size={26} aria-hidden="true" />
                <strong>画布还是空的</strong>
                <p>在「从描述生成」中输入流程，或添加第一个节点。</p>
                <div className="diagram-empty-actions">
                  <button
                    type="button"
                    className="diagram-primary"
                    onClick={() => revealControl(descriptionRef.current)}
                  >
                    <FileText size={15} aria-hidden="true" /> 从描述生成
                  </button>
                  <button type="button" onClick={() => revealControl(newLabelRef.current)}>
                    <Plus size={15} aria-hidden="true" /> 添加第一个节点
                  </button>
                </div>
              </div>
            )}
          </div>
          <p className="diagram-hint">
            选择节点后可用方向键移动，按住 Shift 每次移动
            64；也可以直接拖动节点。连线在「添加连线」中选择起点和终点。
          </p>
        </section>

        <aside className="diagram-inspector" aria-label="节点与连线">
          <section>
            <h2>所选节点</h2>
            {selectedNode ? (
              <>
                <label>
                  所选节点名称
                  <input
                    value={selectedNode.label}
                    maxLength={MAX_LABEL}
                    onChange={(event) => renameNode(selectedNode.id, event.currentTarget.value)}
                  />
                </label>
                <p className="diagram-coords">
                  位置 {selectedNode.x}, {selectedNode.y}
                </p>
                <button
                  type="button"
                  className="diagram-danger"
                  onClick={() => removeNode(selectedNode.id)}
                >
                  <Trash2 size={15} aria-hidden="true" /> 删除节点
                </button>
              </>
            ) : (
              <p className="diagram-hint">在画布或下方列表选择一个节点，即可改名、移动或删除。</p>
            )}
          </section>

          <section>
            <h2>
              节点 <span>{draft.nodes.length}</span>
            </h2>
            {draft.nodes.length ? (
              <ul className="diagram-list">
                {draft.nodes.map((node) => {
                  const label = displayLabel(node);
                  return (
                    <li key={node.id}>
                      <button
                        type="button"
                        className="diagram-node-pick"
                        aria-pressed={node.id === selectedId}
                        onClick={() => setSelectedId(node.id)}
                      >
                        {label}
                      </button>
                      <button
                        type="button"
                        className="diagram-icon-button"
                        aria-label={`删除节点 ${label}`}
                        title="删除节点"
                        onClick={() => removeNode(node.id)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="diagram-hint">还没有节点。</p>
            )}
          </section>

          <section>
            <h2>
              连线 <span>{draft.links.length}</span>
            </h2>
            {draft.links.length ? (
              <ul className="diagram-list">
                {draft.links.map((link) => {
                  const from = nodeById.get(link.from);
                  const to = nodeById.get(link.to);
                  if (!from || !to) return null;
                  const fromLabel = displayLabel(from);
                  const toLabel = displayLabel(to);
                  return (
                    <li key={link.id} className="diagram-link-row">
                      <span>{`${fromLabel} → ${toLabel}`}</span>
                      <button
                        type="button"
                        className="diagram-icon-button"
                        aria-label={`移除连线 ${fromLabel} 到 ${toLabel}`}
                        title="移除连线"
                        onClick={() => removeLink(link.id)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="diagram-hint">还没有连线。</p>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}
