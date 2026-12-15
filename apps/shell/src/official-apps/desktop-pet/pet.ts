export const MAX_NAME = 24;
export const MAX_MESSAGE = 80;
export const MAX_SOURCE_NAME = 120;
export const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
export const MAX_ASSET_BYTES = 128 * 1024;
// 128 KiB of binary WebP becomes about 175 KiB once base64 encoded.
export const MAX_DATA_URL_LENGTH = 180_000;
export const MIN_ASSET_SIDE = 32;
export const MAX_ASSET_SIDE = 512;

export const ALLOWED_SOURCE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type PetSourceType = (typeof ALLOWED_SOURCE_TYPES)[number];

export const PET_MOTIONS = ['bob', 'sway', 'still'] as const;
export type PetMotion = (typeof PET_MOTIONS)[number];

export const MOTION_LABELS: Record<PetMotion, string> = {
  bob: '轻轻弹跳',
  sway: '左右摇摆',
  still: '安静待机',
};

export type PetSource = {
  name: string;
  type: PetSourceType;
  size: number;
};

export type PetAsset = {
  dataUrl: string;
  mime: 'image/webp';
  width: number;
  height: number;
  bytes: number;
  source: PetSource;
};

export type PetState = {
  version: 1;
  name: string;
  message: string;
  asset: PetAsset | null;
  view: '2d' | '3d';
  motion: PetMotion;
  /** Display size in percent. */
  scale: number;
  overlay: boolean;
  /** Floating pet position in viewport percent. */
  restX: number;
  restY: number;
};

export function createPet(): PetState {
  return {
    version: 1,
    name: '小七',
    message: '今天也一起加油。',
    asset: null,
    view: '2d',
    motion: 'bob',
    scale: 100,
    overlay: false,
    restX: 84,
    restY: 72,
  };
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  return `${kib < 10 ? kib.toFixed(1) : Math.round(kib)} KiB`;
}

/**
 * Returns the binary length represented by a base64 data URL, or null when the
 * payload is not valid base64.
 */
export function dataUrlByteLength(dataUrl: string): number | null {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const base64 = dataUrl.slice(comma + 1);
  if (!base64 || base64.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

function isWebpDataUrl(dataUrl: string) {
  if (!dataUrl.startsWith('data:image/webp;base64,')) return false;
  try {
    const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
    return binary.length >= 12 && binary.slice(0, 4) === 'RIFF' && binary.slice(8, 12) === 'WEBP';
  } catch {
    return false;
  }
}

function isText(value: unknown, max: number, allowEmpty = false): value is string {
  return (
    typeof value === 'string' && value.length <= max && (allowEmpty || value.trim().length > 0)
  );
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isMotion(value: unknown): value is PetMotion {
  return typeof value === 'string' && (PET_MOTIONS as readonly string[]).includes(value);
}

function isSourceType(value: unknown): value is PetSourceType {
  return typeof value === 'string' && (ALLOWED_SOURCE_TYPES as readonly string[]).includes(value);
}

function isSource(value: unknown): value is PetSource {
  if (!value || typeof value !== 'object') return false;
  const source = value as Partial<PetSource>;
  return (
    isText(source.name, MAX_SOURCE_NAME) &&
    isSourceType(source.type) &&
    isInteger(source.size, 1, MAX_SOURCE_BYTES)
  );
}

const verifiedAssets = new WeakSet<object>();

export function isPetAsset(value: unknown): value is PetAsset {
  if (!value || typeof value !== 'object') return false;
  if (verifiedAssets.has(value)) return true;
  const asset = value as Partial<PetAsset>;
  if (
    asset.mime !== 'image/webp' ||
    typeof asset.dataUrl !== 'string' ||
    asset.dataUrl.length > MAX_DATA_URL_LENGTH ||
    !isWebpDataUrl(asset.dataUrl)
  ) {
    return false;
  }
  const bytes = dataUrlByteLength(asset.dataUrl);
  const valid =
    isInteger(asset.width, MIN_ASSET_SIDE, MAX_ASSET_SIDE) &&
    isInteger(asset.height, MIN_ASSET_SIDE, MAX_ASSET_SIDE) &&
    isInteger(asset.bytes, 1, MAX_ASSET_BYTES) &&
    bytes === asset.bytes &&
    isSource(asset.source);
  if (valid) verifiedAssets.add(asset);
  return valid;
}

export function reviewPet(draft: PetState) {
  const errors: Record<string, string> = {};
  const name = draft.name.trim();
  const message = draft.message.trim();
  const assetOk = draft.asset !== null && isPetAsset(draft.asset);

  if (!name) errors.name = '请给桌宠起一个名字。';
  else if (name.length > MAX_NAME) errors.name = `名字不能超过 ${MAX_NAME} 个字。`;
  if (message.length > MAX_MESSAGE) errors.message = `想说的话不能超过 ${MAX_MESSAGE} 个字。`;
  if (!draft.asset) errors.asset = '请先导入一张宠物形象图片。';
  else if (!assetOk) errors.asset = '形象数据不完整，请重新导入图片。';

  const pet: PetState = {
    version: 1,
    name,
    message,
    asset: draft.asset,
    view: draft.view === '3d' ? '3d' : '2d',
    motion: isMotion(draft.motion) ? draft.motion : 'bob',
    scale: isInteger(draft.scale, 70, 130) ? draft.scale : 100,
    overlay: Boolean(draft.asset) && draft.overlay,
    restX: isInteger(draft.restX, 0, 100) ? draft.restX : 84,
    restY: isInteger(draft.restY, 0, 100) ? draft.restY : 72,
  };

  return { pet, errors, valid: Object.keys(errors).length === 0 };
}

export function decodePet(data: Record<string, unknown>): PetState {
  if (!Object.keys(data).length) return createPet();
  const { version, name, message, asset, view, motion, scale, overlay, restX, restY } = data;
  const petAsset = asset === null ? null : isPetAsset(asset) ? asset : null;
  if (
    version !== 1 ||
    !isText(name, MAX_NAME) ||
    !isText(message, MAX_MESSAGE, true) ||
    (asset !== null && petAsset === null) ||
    (view !== '2d' && view !== '3d') ||
    !isMotion(motion) ||
    !isInteger(scale, 70, 130) ||
    typeof overlay !== 'boolean' ||
    !isInteger(restX, 0, 100) ||
    !isInteger(restY, 0, 100)
  ) {
    throw new Error('无法读取此版本的桌宠配置，请重新加载。');
  }
  return {
    version: 1,
    name,
    message,
    asset: petAsset,
    view,
    motion,
    scale,
    overlay,
    restX,
    restY,
  };
}

const extraLines = ['眯起眼睛蹭了蹭你。', '轻轻跳了一下。', '歪着头看了看你。'];

/** Runs the persisted decoder over a draft before it is sent to storage. */
export function validatePetForSave(pet: PetState): PetState {
  return decodePet({ ...pet } as Record<string, unknown>);
}

/** Line shown when the owner interacts with the pet; hit starts at 1. */
export function petLine(pet: Pick<PetState, 'name' | 'message'>, hit: number) {
  const name = pet.name.trim() || '桌宠';
  const message = pet.message.trim();
  if (hit <= 1) return message || `${name} 抬起头看了看你。`;
  const extra = extraLines[(hit - 2) % extraLines.length] ?? '蹭了蹭你。';
  return `${name} ${extra}`;
}
