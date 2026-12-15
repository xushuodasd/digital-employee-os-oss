import { Move, X } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { petLine, type PetAsset, type PetState } from './pet';

type Props = {
  pet: PetState;
  asset: PetAsset;
  onClose: () => void;
  onPosition: (x: number, y: number) => void;
};

type Position = { x: number; y: number };

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function locate(clientX: number, clientY: number, scale: number): Position {
  const width = window.innerWidth || 1;
  const height = window.innerHeight || 1;
  const petSize = Math.min(122 * scale, width * 0.38);
  const marginX = Math.min(width / 2, petSize / 2 + 22);
  const marginY = Math.min(height / 2, petSize / 2 + 26);
  return {
    x: clamp(
      Math.round((clientX / width) * 100),
      Math.ceil((marginX / width) * 100),
      Math.floor(((width - marginX) / width) * 100),
    ),
    y: clamp(
      Math.round((clientY / height) * 100),
      Math.ceil((marginY / height) * 100),
      Math.floor(((height - marginY) / height) * 100),
    ),
  };
}

/**
 * Floating pet rendered through a scoped portal host. The host is created when
 * the overlay mounts and removed on unmount, so closing the app, signing out or
 * uninstalling removes the overlay with no leftover DOM.
 */
export function PetOverlay({ pet, asset, onClose, onPosition }: Props) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState<Position>({ x: pet.restX, y: pet.restY });
  const [hit, setHit] = useState(0);
  const [showLine, setShowLine] = useState(false);
  const dragging = useRef(false);
  const name = pet.name.trim() || '桌宠';

  useEffect(() => {
    const element = document.createElement('div');
    element.className = 'desktop-pet-float-host';
    element.dataset.desktopPetOverlay = 'floating-pet';
    document.body.appendChild(element);
    setHost(element);
    return () => {
      element.remove();
    };
  }, []);

  useEffect(() => {
    setPosition(
      locate(
        (pet.restX / 100) * window.innerWidth,
        (pet.restY / 100) * window.innerHeight,
        pet.scale,
      ),
    );
  }, [pet.restX, pet.restY, pet.scale]);

  useEffect(() => {
    if (!showLine) return;
    const timer = window.setTimeout(() => setShowLine(false), 2800);
    return () => window.clearTimeout(timer);
  }, [showLine, hit]);

  function interact() {
    setHit((value) => value + 1);
    setShowLine(true);
  }

  function moveTo(next: Position) {
    setPosition(next);
    onPosition(next.x, next.y);
  }

  function beginDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    dragging.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function drag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging.current) return;
    setPosition(locate(event.clientX, event.clientY, pet.scale));
  }

  function endDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging.current) return;
    dragging.current = false;
    moveTo(locate(event.clientX, event.clientY, pet.scale));
  }

  function nudge(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const step = event.shiftKey ? 6 : 2;
    const delta =
      event.key === 'ArrowLeft'
        ? { x: -step, y: 0 }
        : event.key === 'ArrowRight'
          ? { x: step, y: 0 }
          : event.key === 'ArrowUp'
            ? { x: 0, y: -step }
            : event.key === 'ArrowDown'
              ? { x: 0, y: step }
              : null;
    if (!delta) return;
    event.preventDefault();
    moveTo(
      locate(
        ((position.x + delta.x) / 100) * window.innerWidth,
        ((position.y + delta.y) / 100) * window.innerHeight,
        pet.scale,
      ),
    );
  }

  if (!host) return null;

  const style = {
    left: `${position.x}%`,
    top: `${position.y}%`,
    '--dp-pet-scale': pet.scale / 100,
  } as CSSProperties;
  const bubbleSide = position.x > 58 ? ' is-right' : position.x < 42 ? ' is-left' : '';

  return createPortal(
    <div
      role="region"
      aria-label="桌面悬浮桌宠"
      className={`desktop-pet-float desktop-pet-motion-${pet.motion}`}
      style={style}
    >
      {showLine && (
        <p className={`desktop-pet-float-bubble${bubbleSide}`} role="status">
          {petLine(pet, hit)}
        </p>
      )}
      <div className="desktop-pet-float-tools">
        <button
          type="button"
          className="desktop-pet-float-move"
          aria-label={`移动${name}`}
          title="拖动或使用方向键移动"
          onPointerDown={beginDrag}
          onPointerMove={drag}
          onPointerUp={endDrag}
          onPointerCancel={() => {
            dragging.current = false;
          }}
          onKeyDown={nudge}
        >
          <Move size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="desktop-pet-float-close"
          aria-label="关闭桌面悬浮"
          title="关闭桌面悬浮"
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <button
        type="button"
        className="desktop-pet-float-pet"
        aria-label="轻抚悬浮桌宠"
        onClick={interact}
      >
        <img src={asset.dataUrl} alt={`${name}的悬浮形象`} draggable={false} />
      </button>
      <p className="desktop-pet-float-name">{name}</p>
    </div>,
    host,
  );
}
