import {
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  clamp,
  clampPoint,
  connectionGeometry,
  wrapLabel,
  type Board,
  type BoardElement,
  type ConnectableElement,
  type Point,
} from './board';

export type WhiteboardTool = 'select' | 'pen' | 'note' | 'node' | 'connect';

type BoardCanvasProps = {
  board: Board;
  tool: WhiteboardTool;
  selectedId: string | null;
  penColor: string;
  penWidth: number;
  onSelect: (id: string | null) => void;
  onAdd: (kind: 'note' | 'node', point: Point) => void;
  onCommitStroke: (points: Point[]) => void;
  onMove: (id: string, x: number, y: number, options?: { history?: boolean }) => void;
  onConnect: (from: string, to: string) => boolean;
  onDelete: (id: string) => void;
  onUndo: () => void;
  onRedo: () => void;
};

type DragState = {
  id: string;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  historyPushed: boolean;
};

const ARROW_STEP: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

export default function BoardCanvas({
  board,
  tool,
  selectedId,
  penColor,
  penWidth,
  onSelect,
  onAdd,
  onCommitStroke,
  onMove,
  onConnect,
  onDelete,
  onUndo,
  onRedo,
}: BoardCanvasProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const hintId = useId();
  const rawMarkerId = useId();
  const markerId = `wb-arrow-${rawMarkerId.replace(/[^A-Za-z0-9_-]/g, '')}`;
  const [pen, setPen] = useState<Point>({ x: BOARD_WIDTH / 2, y: BOARD_HEIGHT / 2 });
  const [activeStroke, setActiveStroke] = useState<Point[] | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const activeStrokeRef = useRef<Point[] | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const connectable = new Map<string, ConnectableElement>();
  for (const element of board.elements) {
    if (element.kind !== 'stroke') connectable.set(element.id, element);
  }
  const selectedConnection = board.connections.find((connection) => connection.id === selectedId);
  const contentPointerEvents = tool === 'select' || tool === 'connect' ? 'auto' : 'none';

  useEffect(() => {
    if (tool !== 'pen' && activeStrokeRef.current) finishStroke();
    if (tool !== 'connect') setConnectFrom(null);
    // finishStroke only touches refs and the latest callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  function toBoardPoint(event: { clientX: number; clientY: number }): Point {
    const svg = svgRef.current;
    if (!svg) return clampPoint(pen);
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return clampPoint(pen);
    const scale = Math.min(rect.width / BOARD_WIDTH, rect.height / BOARD_HEIGHT);
    const offsetX = (rect.width - BOARD_WIDTH * scale) / 2;
    const offsetY = (rect.height - BOARD_HEIGHT * scale) / 2;
    return clampPoint({
      x: (event.clientX - rect.left - offsetX) / scale,
      y: (event.clientY - rect.top - offsetY) / scale,
    });
  }

  function finishStroke() {
    const points = activeStrokeRef.current;
    activeStrokeRef.current = null;
    setActiveStroke(null);
    if (points && points.length >= 2) onCommitStroke(points);
  }

  function appendPenPoint(point: Point) {
    setPen(point);
    const current = activeStrokeRef.current;
    if (!current) return;
    const last = current[current.length - 1];
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < 2) return;
    const next = [...current, point];
    activeStrokeRef.current = next;
    setActiveStroke(next);
  }

  function startPenStroke(point: Point) {
    const points = [point];
    activeStrokeRef.current = points;
    setActiveStroke(points);
    setPen(point);
  }

  function handlePointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    svgRef.current?.focus();
    const point = toBoardPoint(event);
    setPen(point);
    if (tool === 'pen') {
      startPenStroke(point);
      svgRef.current?.setPointerCapture?.(event.pointerId);
      event.preventDefault();
      return;
    }
    if (tool === 'note' || tool === 'node') {
      onAdd(tool, point);
      event.preventDefault();
      return;
    }
    if (tool === 'connect') {
      setConnectFrom(null);
      return;
    }
    onSelect(null);
  }

  function handleElementPointerDown(event: ReactPointerEvent<SVGGElement>, element: BoardElement) {
    if (event.button !== 0 || contentPointerEvents === 'none') return;
    event.stopPropagation();
    svgRef.current?.focus();
    if (tool === 'connect') {
      if (element.kind === 'stroke') return;
      event.preventDefault();
      if (!connectFrom) {
        setConnectFrom(element.id);
        return;
      }
      if (connectFrom === element.id) {
        setConnectFrom(null);
        return;
      }
      onConnect(connectFrom, element.id);
      setConnectFrom(null);
      return;
    }
    if (tool !== 'select') return;
    onSelect(element.id);
    if (element.kind === 'stroke') return;
    const point = toBoardPoint(event);
    dragRef.current = {
      id: element.id,
      startX: point.x,
      startY: point.y,
      originX: element.x,
      originY: element.y,
      historyPushed: false,
    };
    svgRef.current?.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  function handlePointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const point = toBoardPoint(event);
    if (activeStrokeRef.current) {
      appendPenPoint(point);
      return;
    }
    const drag = dragRef.current;
    if (drag) {
      onMove(
        drag.id,
        drag.originX + (point.x - drag.startX),
        drag.originY + (point.y - drag.startY),
        { history: !drag.historyPushed },
      );
      drag.historyPushed = true;
      return;
    }
    if (tool === 'pen') setPen(point);
  }

  function handlePointerEnd(event: ReactPointerEvent<SVGSVGElement>) {
    if (activeStrokeRef.current) finishStroke();
    dragRef.current = null;
    if (svgRef.current?.hasPointerCapture?.(event.pointerId)) {
      svgRef.current?.releasePointerCapture?.(event.pointerId);
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<SVGSVGElement>) {
    if (event.defaultPrevented) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) onRedo();
      else onUndo();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (activeStrokeRef.current) finishStroke();
      else if (connectFrom) setConnectFrom(null);
      else onSelect(null);
      return;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId) {
      event.preventDefault();
      onDelete(selectedId);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      if (tool !== 'pen') return;
      event.preventDefault();
      if (activeStrokeRef.current) finishStroke();
      else startPenStroke(pen);
      return;
    }
    const direction = ARROW_STEP[event.key];
    if (!direction) return;
    event.preventDefault();
    const step = event.shiftKey ? 16 : 4;
    if (tool === 'pen') {
      appendPenPoint({
        x: clamp(pen.x + direction.x * step, 0, BOARD_WIDTH),
        y: clamp(pen.y + direction.y * step, 0, BOARD_HEIGHT),
      });
      return;
    }
    const selected = board.elements.find((element) => element.id === selectedId);
    if (selected && selected.kind !== 'stroke') {
      onMove(selected.id, selected.x + direction.x * step, selected.y + direction.y * step, {
        history: true,
      });
    }
  }

  const hint =
    tool === 'pen'
      ? '画笔：在画布上拖动绘制；聚焦画布后方向键移动，Enter 开始或结束描边。'
      : tool === 'connect'
        ? connectFrom
          ? '已选起点，点击另一个便签或节点完成连线。'
          : '点击第一个便签或节点作为连线起点。'
        : tool === 'note' || tool === 'node'
          ? `点击画布放置${tool === 'note' ? '便签' : '节点'}，放置后可编辑文字和颜色。`
          : '选择：拖动便签或节点调整位置，方向键可微移，Delete 删除，Ctrl+Z 撤销。';

  return (
    <section className="wb-canvas-panel" aria-label="画布">
      <div className={`wb-canvas-wrap is-${tool}`}>
        <svg
          ref={svgRef}
          className="wb-canvas"
          viewBox={`0 0 ${BOARD_WIDTH} ${BOARD_HEIGHT}`}
          preserveAspectRatio="xMidYMid meet"
          role="application"
          aria-label={`白板画布：${board.title.trim() || '未命名'}`}
          aria-describedby={hintId}
          tabIndex={0}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onKeyDown={handleKeyDown}
        >
          <defs>
            <pattern id="wb-canvas-grid" width="40" height="40" patternUnits="userSpaceOnUse">
              <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#e5ddcd" strokeWidth="1" />
            </pattern>
            <marker
              id={markerId}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#7a6a55" />
            </marker>
          </defs>
          <rect width={BOARD_WIDTH} height={BOARD_HEIGHT} fill="#fbf7ed" />
          <rect width={BOARD_WIDTH} height={BOARD_HEIGHT} fill="url(#wb-canvas-grid)" />

          {board.connections.map((connection) => {
            const from = connectable.get(connection.from);
            const to = connectable.get(connection.to);
            if (!from || !to) return null;
            const line = connectionGeometry(from, to);
            const selected = selectedId === connection.id;
            return (
              <g key={connection.id}>
                <line
                  x1={line.x1}
                  y1={line.y1}
                  x2={line.x2}
                  y2={line.y2}
                  stroke={selected ? '#1f6f63' : '#7a6a55'}
                  strokeWidth={selected ? 3 : 2}
                  markerEnd={`url(#${markerId})`}
                  pointerEvents="none"
                />
                <line
                  className="wb-connection-hit"
                  x1={line.x1}
                  y1={line.y1}
                  x2={line.x2}
                  y2={line.y2}
                  stroke="transparent"
                  strokeWidth={16}
                  pointerEvents={contentPointerEvents}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.stopPropagation();
                    svgRef.current?.focus();
                    onSelect(connection.id);
                  }}
                />
              </g>
            );
          })}

          {board.elements.map((element) => {
            if (element.kind === 'stroke') {
              const selected = selectedId === element.id;
              const points = element.points.map((point) => `${point.x},${point.y}`).join(' ');
              const xs = element.points.map((point) => point.x);
              const ys = element.points.map((point) => point.y);
              return (
                <g
                  key={element.id}
                  style={{ pointerEvents: contentPointerEvents }}
                  onPointerDown={(event) => handleElementPointerDown(event, element)}
                >
                  <polyline
                    points={points}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={Math.max(16, element.width + 10)}
                    strokeLinecap="round"
                  />
                  <polyline
                    points={points}
                    fill="none"
                    stroke={element.color}
                    strokeWidth={element.width}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {selected && (
                    <rect
                      x={Math.min(...xs) - 10}
                      y={Math.min(...ys) - 10}
                      width={Math.max(...xs) - Math.min(...xs) + 20}
                      height={Math.max(...ys) - Math.min(...ys) + 20}
                      fill="none"
                      stroke="#1f6f63"
                      strokeWidth={2}
                      strokeDasharray="6 4"
                      rx={8}
                      pointerEvents="none"
                    />
                  )}
                </g>
              );
            }
            if (element.kind === 'note') {
              const selected = selectedId === element.id;
              const lines = wrapLabel(
                element.text,
                Math.max(4, Math.floor((element.w - 28) / 15)),
                Math.max(1, Math.floor((element.h - 24) / 20)),
              );
              return (
                <g
                  key={element.id}
                  style={{ pointerEvents: contentPointerEvents }}
                  onPointerDown={(event) => handleElementPointerDown(event, element)}
                >
                  <rect
                    x={element.x}
                    y={element.y}
                    width={element.w}
                    height={element.h}
                    rx={12}
                    fill={element.color}
                    stroke="#6b5b3e"
                    strokeOpacity={0.28}
                    strokeWidth={1.5}
                  />
                  <text
                    x={element.x + 14}
                    y={element.y + 30}
                    fontFamily="'Microsoft YaHei','PingFang SC',sans-serif"
                    fontSize={15}
                    fontWeight={500}
                    fill="#2f2a20"
                  >
                    {lines.map((line, index) => (
                      <tspan key={index} x={element.x + 14} dy={index === 0 ? 0 : 20}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                  {selected && (
                    <rect
                      x={element.x - 4}
                      y={element.y - 4}
                      width={element.w + 8}
                      height={element.h + 8}
                      rx={15}
                      fill="none"
                      stroke="#1f6f63"
                      strokeWidth={2}
                      strokeDasharray="6 4"
                    />
                  )}
                </g>
              );
            }
            const selected = selectedId === element.id;
            const lines = wrapLabel(
              element.label,
              Math.max(4, Math.floor((element.w - 42) / 15)),
              Math.max(1, Math.floor((element.h - 24) / 20)),
            );
            return (
              <g
                key={element.id}
                style={{ pointerEvents: contentPointerEvents }}
                onPointerDown={(event) => handleElementPointerDown(event, element)}
              >
                <rect
                  x={element.x}
                  y={element.y}
                  width={element.w}
                  height={element.h}
                  rx={9}
                  fill="#fffdf7"
                  stroke={element.color}
                  strokeWidth={2}
                />
                <rect
                  x={element.x}
                  y={element.y}
                  width={8}
                  height={element.h}
                  rx={4}
                  fill={element.color}
                />
                <text
                  x={element.x + 20}
                  y={element.y + 30}
                  fontFamily="'Microsoft YaHei','PingFang SC',sans-serif"
                  fontSize={15}
                  fontWeight={600}
                  fill="#2f2a20"
                >
                  {lines.map((line, index) => (
                    <tspan key={index} x={element.x + 20} dy={index === 0 ? 0 : 20}>
                      {line}
                    </tspan>
                  ))}
                </text>
                {selected && (
                  <rect
                    x={element.x - 4}
                    y={element.y - 4}
                    width={element.w + 8}
                    height={element.h + 8}
                    rx={12}
                    fill="none"
                    stroke="#1f6f63"
                    strokeWidth={2}
                    strokeDasharray="6 4"
                  />
                )}
              </g>
            );
          })}

          {activeStroke && activeStroke.length > 0 && (
            <polyline
              points={activeStroke.map((point) => `${point.x},${point.y}`).join(' ')}
              fill="none"
              stroke={penColor}
              strokeWidth={penWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.85}
              pointerEvents="none"
            />
          )}

          {tool === 'pen' && (
            <g pointerEvents="none" aria-hidden="true">
              <circle
                cx={pen.x}
                cy={pen.y}
                r={Math.max(5, penWidth)}
                fill="none"
                stroke={penColor}
                strokeWidth={1.5}
              />
              <line
                x1={pen.x - 9}
                y1={pen.y}
                x2={pen.x + 9}
                y2={pen.y}
                stroke={penColor}
                strokeWidth={1}
              />
              <line
                x1={pen.x}
                y1={pen.y - 9}
                x2={pen.x}
                y2={pen.y + 9}
                stroke={penColor}
                strokeWidth={1}
              />
            </g>
          )}
        </svg>

        {board.elements.length === 0 && !activeStroke && (
          <div className="wb-empty" aria-hidden="true">
            <strong>白板还是空的</strong>
            <span>用画笔自由绘制，或选择便签、节点和连线来整理内容。</span>
          </div>
        )}
      </div>
      <p className="wb-canvas-hint" id={hintId}>
        {hint}
      </p>
      {selectedConnection && <span className="wb-sr-only">已选择一条连线</span>}
    </section>
  );
}
