import { useEffect, useState, type CSSProperties, type PointerEvent } from 'react';
import { petLine, type PetAsset, type PetState } from './pet';

type Props = {
  pet: PetState;
  asset: PetAsset;
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function PetStage({ pet, asset }: Props) {
  const [hit, setHit] = useState(0);
  const [showLine, setShowLine] = useState(false);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const name = pet.name.trim() || '桌宠';

  useEffect(() => {
    if (!showLine) return;
    const timer = window.setTimeout(() => setShowLine(false), 2800);
    return () => window.clearTimeout(timer);
  }, [showLine, hit]);

  function interact() {
    setHit((value) => value + 1);
    setShowLine(true);
  }

  function followPointer(event: PointerEvent<HTMLDivElement>) {
    if (pet.view !== '3d') return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;
    setTilt({ x: clamp(y * 18, -10, 10), y: clamp(x * 24, -14, 14) });
  }

  const planeStyle = {
    '--dp-tilt-x': `${tilt.x}deg`,
    '--dp-tilt-y': `${tilt.y}deg`,
    '--dp-pet-scale': pet.scale / 100,
  } as CSSProperties;

  return (
    <div
      className={`desktop-pet-stage desktop-pet-motion-${pet.motion}${
        pet.view === '3d' ? ' is-3d' : ''
      }`}
      onPointerMove={followPointer}
      onPointerLeave={() => setTilt({ x: 0, y: 0 })}
      data-view={pet.view}
    >
      <div className="desktop-pet-stage-sky" aria-hidden="true" />
      <div className="desktop-pet-stage-floor" aria-hidden="true" />
      {showLine && (
        <p className="desktop-pet-bubble" role="status">
          {petLine(pet, hit)}
        </p>
      )}
      <div className="desktop-pet-plane" style={planeStyle}>
        <button
          type="button"
          className="desktop-pet-avatar"
          aria-label={`和${name}互动`}
          onClick={interact}
        >
          <img src={asset.dataUrl} alt={`${name}的桌宠形象`} draggable={false} />
        </button>
        <div className="desktop-pet-shadow" aria-hidden="true" />
      </div>
      <p className="desktop-pet-stage-hint">
        {pet.view === '3d' ? '移动指针查看立牌角度' : '点击形象互动'}
        <span aria-hidden="true"> · </span>
        {pet.motion === 'still' ? '安静待机中' : '它正在自己活动'}
      </p>
    </div>
  );
}
