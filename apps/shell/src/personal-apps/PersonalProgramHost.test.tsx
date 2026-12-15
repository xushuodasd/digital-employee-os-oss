import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import PersonalProgramHost from './PersonalProgramHost';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useSessionStore.setState({ status: 'signedOut', token: null, user: null });
});

it('tells the user when the deployment does not allow a program window', async () => {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'scoped-token',
    user: { id: 'owner', orgId: 'org-1', displayName: 'Owner', email: '', roles: [] },
  });
  const create = vi
    .spyOn(api, 'createPersonalProgramWebSession')
    .mockRejectedValue(
      new ApiError(503, 'PERSONAL_PROGRAM_WINDOW_UNAVAILABLE', 'window unavailable'),
    );

  const { container } = render(
    <PersonalProgramHost
      personalProgram={{
        appId: 'program-1',
        versionId: 'v-1',
        name: '七曜小账程序',
        preview: false,
      }}
    />,
  );

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('部署未开放程序窗口');
  expect(create).toHaveBeenCalledWith('scoped-token', 'org-1', 'program-1', 'v-1', false, {
    mode: 'window',
    signal: expect.anything(),
  });
  expect(container.querySelector('iframe')).toBeNull();
});
