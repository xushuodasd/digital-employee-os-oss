import type { CSSProperties } from 'react';

function makeStars() {
  let seed = 7814;
  const sample = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  return Array.from({ length: 158 }, (_, index) => {
    const strength = sample();
    const diameter = strength > 0.96 ? 2.2 : strength > 0.77 ? 1.45 : 0.9;
    const twinkle = strength > 0.93;
    const style = {
      left: `${(sample() * 100).toFixed(2)}%`,
      top: `${(sample() * 100).toFixed(2)}%`,
      color: strength > 0.83 ? 'var(--public-hero-ink)' : 'var(--public-hero-copy-ink)',
      '--star-size': `${diameter}px`,
      '--star-light': (0.18 + strength * 0.64).toFixed(2),
      animationDelay: twinkle ? `${(-sample() * 18).toFixed(2)}s` : undefined,
      animationDuration: twinkle ? `${(14 + sample() * 10).toFixed(2)}s` : undefined,
    } as CSSProperties;
    return { index, style, twinkle };
  });
}

const stars = makeStars();

export default function PublicStarfield() {
  return (
    <div className="public-starfield" aria-hidden="true">
      {stars.map(({ index, style, twinkle }) => (
        <span
          key={index}
          className={twinkle ? 'public-starfield-twinkle' : undefined}
          style={style}
        />
      ))}
    </div>
  );
}
