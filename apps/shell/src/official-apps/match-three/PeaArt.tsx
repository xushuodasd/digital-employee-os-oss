export const PEA_NAMES = ['青圆豆', '翡翠荚', '双生豆', '紫花豆', '露珠豆'] as const;

export function peaName(type: number) {
  return PEA_NAMES[type] ?? '豌豆';
}

type PeaArtProps = { type: number };

/** Original pea illustrations drawn with plain SVG so no external assets are needed. */
export function PeaArt({ type }: PeaArtProps) {
  return (
    <svg
      className="pea-art"
      viewBox="0 0 40 40"
      aria-hidden="true"
      focusable="false"
      role="presentation"
    >
      {type === 0 && (
        <g>
          <circle cx="20" cy="21" r="11.5" fill="#8fbe45" stroke="#486d22" strokeWidth="1.7" />
          <circle cx="16" cy="16.5" r="3.1" fill="#e0f0bd" opacity="0.9" />
          <circle cx="24" cy="24.5" r="1.5" fill="#486d22" opacity="0.6" />
        </g>
      )}
      {type === 1 && (
        <g>
          <path
            d="M8.5 26.5c.6-8.6 7.8-14.8 21-14.2 1.7 6.2-3.4 13.8-11.8 16-3.9 1-7.7.5-9.2-1.8Z"
            fill="#a9d05c"
            stroke="#486d22"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <circle cx="16" cy="22.5" r="2.5" fill="#eef7d3" />
          <circle cx="21.5" cy="20.3" r="2.5" fill="#eef7d3" />
          <circle cx="26.3" cy="18.2" r="2.3" fill="#eef7d3" />
          <path
            d="M9 26.3c2.3 1.3 5.6 1.5 8.8.8"
            fill="none"
            stroke="#486d22"
            strokeWidth="1"
            opacity="0.5"
          />
        </g>
      )}
      {type === 2 && (
        <g>
          <circle cx="15" cy="23.5" r="8.4" fill="#cbd96b" stroke="#6b7a22" strokeWidth="1.7" />
          <circle cx="26" cy="17.8" r="7.6" fill="#a9bd45" stroke="#6b7a22" strokeWidth="1.7" />
          <circle cx="12.5" cy="20.5" r="2.3" fill="#fbf8d8" opacity="0.9" />
          <circle cx="23.5" cy="15" r="2" fill="#fbf8d8" opacity="0.9" />
        </g>
      )}
      {type === 3 && (
        <g>
          <ellipse
            cx="20"
            cy="12"
            rx="5.2"
            ry="6.3"
            fill="#a98bdc"
            stroke="#5f478f"
            strokeWidth="1.5"
          />
          <ellipse
            cx="12.5"
            cy="18.5"
            rx="5"
            ry="5.8"
            fill="#997ad2"
            stroke="#5f478f"
            strokeWidth="1.5"
          />
          <ellipse
            cx="27.5"
            cy="18.5"
            rx="5"
            ry="5.8"
            fill="#b79ae5"
            stroke="#5f478f"
            strokeWidth="1.5"
          />
          <circle cx="16.2" cy="26.2" r="4.6" fill="#a98bdc" stroke="#5f478f" strokeWidth="1.5" />
          <circle cx="23.8" cy="26.2" r="4.6" fill="#997ad2" stroke="#5f478f" strokeWidth="1.5" />
          <circle cx="20" cy="20.5" r="4.4" fill="#f3ce62" stroke="#a17524" strokeWidth="1.5" />
        </g>
      )}
      {type === 4 && (
        <g>
          <path
            d="M20 7.5c5.7 7 9 11 9 15a9 9 0 0 1-18 0c0-4 3.3-8 9-15Z"
            fill="#6fc2b4"
            stroke="#2c746b"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <circle cx="16.5" cy="21.5" r="2.7" fill="#dcf6ef" opacity="0.9" />
          <path
            d="M24.5 25.5c-.9 1.2-2 1.9-3.3 2.2"
            fill="none"
            stroke="#2c746b"
            strokeWidth="1.1"
            opacity="0.55"
            strokeLinecap="round"
          />
        </g>
      )}
      {type !== 0 && type !== 1 && type !== 2 && type !== 3 && type !== 4 && (
        <circle cx="20" cy="20" r="10" fill="#b6c79a" stroke="#486d22" strokeWidth="1.5" />
      )}
    </svg>
  );
}
