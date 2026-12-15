export type OfficialAppId = `official-${string}`;

export type AppId =
  | 'app-store'
  | 'system-files'
  | 'system-settings'
  | 'system-web'
  | 'system-employees'
  | 'system-terminal'
  | 'system-xunxing'
  | 'system-xunxing-demo'
  | 'system-personal-apps'
  | 'personal-program'
  | 'remote-app'
  | OfficialAppId;

export type ShortcutId = AppId | `personal-app:${string}`;

export function isPersonalShortcut(id: string): id is `personal-app:${string}` {
  return /^personal-app:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
}

export type RemoteAppWindow = {
  appId: string;
  name: string;
  entryUrl: string;
  origin: string;
  permissions: string[];
};

export type PersonalProgramWindow = {
  appId: string;
  versionId: string;
  name: string;
  preview: boolean;
};

export type SystemWorkspaceId = 'personal' | 'team';
export type DesktopWorkspaceId = SystemWorkspaceId | 'internal';

export type Theme = 'light' | 'dark';
export type SnapLayout =
  'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type SnapPreview = 'left' | 'right' | 'top' | null;

export type Bounds = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type WindowState = Bounds & {
  id: string;
  appId: AppId;
  z: number;
  minimized: boolean;
  maximized: boolean;
  snap: SnapLayout | null;
  restore?: Bounds;
  remoteApp?: RemoteAppWindow;
  personalProgram?: PersonalProgramWindow;
};

export type Notification = {
  id: string;
  title: string;
  body: string;
  time: string;
  read: boolean;
};

export type DesktopToast = {
  id: string;
  title: string;
  body: string;
};
