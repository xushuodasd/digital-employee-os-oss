import { describe, expect, it } from 'vitest';
import {
  MAX_ASSET_BYTES,
  createPet,
  dataUrlByteLength,
  decodePet,
  formatBytes,
  isPetAsset,
  petLine,
  reviewPet,
  type PetAsset,
  type PetState,
} from './pet';
import { validateSelectedFile } from './petImage';

function webpFixture(extra = 'pet-fixture') {
  return 'RIFF' + '\u0000'.repeat(4) + 'WEBP' + extra;
}

function fixtureAsset(overrides: Partial<PetAsset> = {}): PetAsset {
  const binary = webpFixture();
  return {
    dataUrl: `data:image/webp;base64,${btoa(binary)}`,
    mime: 'image/webp',
    width: 240,
    height: 320,
    bytes: binary.length,
    source: { name: 'miao.png', type: 'image/png', size: 24_000 },
    ...overrides,
  };
}

function savedPet(overrides: Partial<PetState> = {}): PetState {
  return {
    ...createPet(),
    name: '得福',
    message: '早点休息。',
    asset: fixtureAsset(),
    view: '3d',
    motion: 'sway',
    scale: 115,
    overlay: true,
    restX: 60,
    restY: 42,
    ...overrides,
  };
}

describe('桌宠配置', () => {
  it('starts from a usable empty state and round-trips a versioned payload', () => {
    const empty = createPet();
    expect(empty).toMatchObject({ version: 1, name: '小七', asset: null, overlay: false });
    expect(decodePet({})).toEqual(empty);

    const pet = savedPet();
    expect(decodePet(JSON.parse(JSON.stringify(pet)) as Record<string, unknown>)).toEqual(pet);
    expect(isPetAsset(pet.asset)).toBe(true);
  });

  it('rejects damaged or unsupported persisted payloads', () => {
    expect(() => decodePet({ ...savedPet(), version: 2 })).toThrow('无法读取此版本');
    expect(() => decodePet({ ...savedPet(), scale: 200 })).toThrow('无法读取此版本');
    expect(() => decodePet({ ...savedPet(), overlay: 'yes' })).toThrow('无法读取此版本');
    expect(() => decodePet({ ...savedPet(), asset: fixtureAsset({ bytes: 12 }) })).toThrow(
      '无法读取此版本',
    );
    expect(() =>
      decodePet({
        ...savedPet(),
        asset: fixtureAsset({
          dataUrl: `data:image/webp;base64,${btoa('not-a-webp-payload')}`,
        }),
      }),
    ).toThrow('无法读取此版本');
  });

  it('rejects a persisted asset above the safe size', () => {
    const asset = fixtureAsset();
    const payload = savedPet({ asset: { ...asset, bytes: MAX_ASSET_BYTES + 1 } });
    expect(() => decodePet(payload as unknown as Record<string, unknown>)).toThrow(
      '无法读取此版本',
    );
  });

  it('normalizes editable fields and reports missing images', () => {
    const draft = { ...createPet(), name: '  阿团  ', message: '  一起晒太阳  ' };
    const missing = reviewPet(draft);
    expect(missing.valid).toBe(false);
    expect(missing.errors.asset).toContain('请先导入');
    expect(missing.pet.name).toBe('阿团');
    expect(missing.pet.message).toBe('一起晒太阳');
    expect(missing.pet.overlay).toBe(false);

    const ready = reviewPet({
      ...draft,
      asset: fixtureAsset(),
      overlay: true,
    });
    expect(ready.valid).toBe(true);
    expect(ready.errors).toEqual({});
    expect(ready.pet.overlay).toBe(true);
  });

  it('interacts with the configured greeting before rotating through reactions', () => {
    const pet = { name: '得福', message: '早点休息。' };
    expect(petLine(pet, 1)).toBe('早点休息。');
    expect(petLine(pet, 2)).toBe('得福 眯起眼睛蹭了蹭你。');
    expect(petLine(pet, 3)).toBe('得福 轻轻跳了一下。');
    expect(petLine({ name: '', message: '' }, 1)).toBe('桌宠 抬起头看了看你。');
  });
});

describe('导入前检查', () => {
  it('accepts the supported image types and sizes', () => {
    expect(validateSelectedFile({ type: 'image/png', size: 1024 })).toBeNull();
    expect(validateSelectedFile({ type: 'image/jpeg', size: 1024 })).toBeNull();
    expect(validateSelectedFile({ type: 'image/webp', size: 1024 })).toBeNull();
  });

  it('gives specific feedback for unsafe or unsupported files', () => {
    expect(validateSelectedFile({ type: 'image/gif', size: 1024 })).toContain('仅支持');
    expect(validateSelectedFile({ type: 'image/png', size: 0 })).toContain('空文件');
    expect(validateSelectedFile({ type: 'image/png', size: 9 * 1024 * 1024 })).toContain('8 MiB');
  });
});

describe('图片体积计算', () => {
  it('counts base64 bytes exactly, including padding', () => {
    expect(dataUrlByteLength('data:image/webp;base64,AAAA')).toBe(3);
    expect(dataUrlByteLength('data:image/webp;base64,AAA=')).toBe(2);
    expect(dataUrlByteLength('data:image/webp;base64,AA==')).toBe(1);
    expect(dataUrlByteLength('data:image/webp;base64,not valid')).toBeNull();
    expect(dataUrlByteLength('data:image/webp;base64,')).toBeNull();
  });

  it('formats quota labels in the unit users expect', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KiB');
    expect(formatBytes(MAX_ASSET_BYTES)).toBe('128 KiB');
  });
});
