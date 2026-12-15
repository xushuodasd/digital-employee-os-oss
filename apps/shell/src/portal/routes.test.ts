import { describe, expect, it } from 'vitest';
import { loginNext, loginPath } from './routes';

describe('portal login return', () => {
  it('retains query and fragment for existing console pages', () => {
    const next = '/console/credits?ref=portal#statement';
    expect(loginNext(next)).toBe(next);
    expect(new URL(loginPath(next), 'https://qiyao.test').searchParams.get('next')).toBe(next);
  });

  it.each([
    '/account',
    '/dlc?ref=home',
    '/console/os-system',
    '/console/os',
    '/console/download',
    '/console/usage',
    '/console/api-keys',
    '/console/settings',
    '/console/models',
    '/console/pilot#request-credit',
    '/console/pilot/manage',
  ])('accepts the supported return path %s', (path) => expect(loginNext(path)).toBe(path));

  it.each([
    ['/console', '/console/os-system'],
    ['/download', '/console/download'],
  ])('opens the current destination for %s', (path, current) => {
    expect(loginNext(path + '?ref=old#container')).toBe(current + '?ref=old#container');
  });

  it('normalizes the retired validation and daily brief routes', () => {
    expect(loginNext('/console/daily-brief?ref=saved#report')).toBe('/console/os?ref=saved#report');
    expect(loginNext('/console/os/daily-brief')).toBe('/console/os');
    expect(loginNext('/console/os/validation')).toBe('/console/os');
  });

  it.each([
    '//other.test/console',
    '/\\other.test/console',
    '/\n/[invalid',
    'https://other.test/console',
    'javascript:alert(1)',
    '/console/%2f%2fother.test',
    '/console/unknown',
    '/v1/auth/desktop/authorize',
    '/login',
    null,
  ])('falls back to the account for %s', (next) => {
    expect(loginNext(next)).toBe('/account');
  });
});
