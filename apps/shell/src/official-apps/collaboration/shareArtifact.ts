import { api } from '../../api/client';
import { newId } from '../../shell/id';

type ShareSource = { workspaceId: string; path: string; runId?: string };

export function createRoomArtifactSharer(token: string, orgId: string) {
  const pending = new Map<string, string>();
  return async (roomId: string, source: ShareSource, signal: AbortSignal) => {
    const key = JSON.stringify([roomId, source.workspaceId, source.path, source.runId ?? null]);
    const clientId = pending.get(key) ?? newId();
    pending.set(key, clientId);
    const result = await api.shareCollaborationArtifact(
      token,
      orgId,
      roomId,
      { ...source, clientId },
      signal,
    );
    if (pending.get(key) === clientId) pending.delete(key);
    return result;
  };
}

export type RoomArtifactSharer = ReturnType<typeof createRoomArtifactSharer>;
