import type {
  ApiErrorBody,
  CreateInviteResponse,
  DownloadUrlResponse,
  ThumbnailUrlResponse,
  DriveFile,
  Folder,
  FolderContents,
  InitiateUploadResponse,
  LoginResponse,
  RefreshResponse,
  ResumeUploadResponse,
  StorageUsage,
  TrashContents,
  ShareResource,
  ListSharesResponse,
  ShareLink,
  Device,
  DeviceLinkInfo,
  PublicLinkInfo,
  SharedWithMeResponse,
  PreferencesResponse,
  DesktopRelease,
  DownloadSelection,
  DownloadManifest,
} from './types';
import { clearSession, getAccessToken, getRefreshToken, saveAccessToken } from './tokenStore';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Set by AuthProvider so the client can react to a session that's
// unrecoverable (refresh token itself expired/invalid) without a
// circular import between client.ts and the auth context.
let onSessionExpired: (() => void) | null = null;
export function setOnSessionExpired(handler: () => void): void {
  onSessionExpired = handler;
}

let refreshPromise: Promise<string> | null = null;

async function refreshAccessToken(): Promise<string> {
  // Coalesce concurrent 401s into a single refresh call.
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const refreshToken = getRefreshToken();
    if (!refreshToken) throw new ApiError(401, 'NO_REFRESH_TOKEN', 'No refresh token available');

    const res = await fetch('/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (!res.ok) throw new ApiError(res.status, 'REFRESH_FAILED', 'Session expired');

    const data = (await res.json()) as RefreshResponse;
    saveAccessToken(data.accessToken);
    return data.accessToken;
  })();

  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  auth?: boolean; // defaults to true
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, auth = true } = options;

  const doFetch = async (token: string | null): Promise<Response> =>
    fetch(path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  let res = await doFetch(auth ? getAccessToken() : null);

  if (auth && res.status === 401) {
    let newToken: string;
    try {
      newToken = await refreshAccessToken();
    } catch (err) {
      // Only sign out when the server actually rejected the refresh token.
      // A network blip, or the server restarting mid-deploy (5xx), must not
      // log you out: that's just "try again", not "your session is over".
      const rejected = err instanceof ApiError && (err.status === 401 || err.status === 403 || err.code === 'NO_REFRESH_TOKEN');
      if (!rejected) throw err;
      clearSession();
      onSessionExpired?.();
      throw new ApiError(401, 'SESSION_EXPIRED', 'Your session expired, please sign in again');
    }
    res = await doFetch(newToken);
  }

  if (!res.ok) {
    let body: ApiErrorBody | null = null;
    try {
      body = (await res.json()) as ApiErrorBody;
    } catch {
      // non-JSON error body, fall through
    }
    throw new ApiError(res.status, body?.error.code ?? 'UNKNOWN', body?.error.message ?? res.statusText);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  login: (email: string, password: string) =>
    request<LoginResponse>('/auth/login', { method: 'POST', body: { email, password }, auth: false }),

  acceptInvite: (token: string, email: string, password: string) =>
    request<LoginResponse>('/invites/accept', { method: 'POST', body: { token, email, password }, auth: false }),

  createInvite: (email?: string) =>
    request<CreateInviteResponse>('/invites', { method: 'POST', body: email ? { email } : {} }),

  getFolder: (id: string) => request<FolderContents>(`/folders/${id}`),

  createFolder: (name: string, parentId: string) =>
    request<Folder>('/folders', { method: 'POST', body: { name, parentId } }),

  renameFolder: (id: string, name: string) => request<Folder>(`/folders/${id}`, { method: 'PATCH', body: { name } }),

  moveFolder: (id: string, parentId: string) =>
    request<Folder>(`/folders/${id}`, { method: 'PATCH', body: { parentId } }),

  setFolderAppearance: (id: string, appearance: { icon?: string | null; color?: string | null }) =>
    request<Folder>(`/folders/${id}`, { method: 'PATCH', body: appearance }),

  deleteFolder: (id: string) => request<void>(`/folders/${id}`, { method: 'DELETE' }),

  renameFile: (id: string, name: string) => request<DriveFile>(`/files/${id}`, { method: 'PATCH', body: { name } }),

  moveFile: (id: string, folderId: string) =>
    request<DriveFile>(`/files/${id}`, { method: 'PATCH', body: { folderId } }),

  deleteFile: (id: string) => request<void>(`/files/${id}`, { method: 'DELETE' }),

  initiateUpload: (folderId: string, name: string, sizeBytes: number, mimeType: string) =>
    request<InitiateUploadResponse>('/files/uploads', {
      method: 'POST',
      body: { folderId, name, sizeBytes, mimeType },
    }),

  resumeUpload: (fileId: string) => request<ResumeUploadResponse>(`/files/uploads/${fileId}`),

  completeUpload: (fileId: string, parts: { partNumber: number; eTag: string }[]) =>
    request<DriveFile>(`/files/uploads/${fileId}/complete`, { method: 'POST', body: { parts } }),

  getDownloadUrl: (fileId: string) => request<DownloadUrlResponse>(`/files/${fileId}/download`),
  createZipDownload: (sel: DownloadSelection) =>
    request<{ url: string; fileName: string }>('/downloads/zip', { method: 'POST', body: sel }),
  getDownloadManifest: (sel: DownloadSelection) => request<DownloadManifest>('/downloads/manifest', { method: 'POST', body: sel }),
  getThumbnailUrl: (fileId: string) => request<ThumbnailUrlResponse>(`/files/${fileId}/thumbnail-url`),

  getStorageUsage: () => request<StorageUsage>('/files/storage'),

  getTrash: () => request<TrashContents>('/folders/trash/all'),

  restoreFolder: (id: string) => request<Folder>(`/folders/${id}/restore`, { method: 'POST' }),

  restoreFile: (id: string) => request<DriveFile>(`/files/${id}/restore`, { method: 'POST' }),

  permanentlyDeleteFolder: (id: string) => request<void>(`/folders/${id}`, { method: 'DELETE' }),

  permanentlyDeleteFile: (id: string) => request<void>(`/files/${id}`, { method: 'DELETE' }),

  createShare: (resourceType: 'folder' | 'file', resourceId: string, email: string) =>
    request<ShareResource>('/shares', { method: 'POST', body: { resourceType, resourceId, email } }),

  deleteShare: (id: string) => request<void>(`/shares/${id}`, { method: 'DELETE' }),

  listShares: (resourceType: 'folder' | 'file', resourceId: string) =>
    request<ListSharesResponse>(`/shares?resourceType=${resourceType}&resourceId=${resourceId}`),

  upsertLink: (resourceType: 'folder' | 'file', resourceId: string, expiresAt?: string | null) =>
    request<ShareLink>('/shares/link', {
      method: 'PUT',
      body: expiresAt === undefined ? { resourceType, resourceId } : { resourceType, resourceId, expiresAt },
    }),
  resetLink: (resourceType: 'folder' | 'file', resourceId: string) =>
    request<ShareLink>('/shares/link/reset', { method: 'POST', body: { resourceType, resourceId } }),
  deleteLink: (resourceType: 'folder' | 'file', resourceId: string) =>
    request<void>(`/shares/link?resourceType=${resourceType}&resourceId=${resourceId}`, { method: 'DELETE' }),

  /** No auth: the public download page. */
  getPublicLink: (token: string, folderId?: string) =>
    request<PublicLinkInfo>(
      `/public/${encodeURIComponent(token)}/info${folderId ? `?folder=${encodeURIComponent(folderId)}` : ''}`,
      { auth: false },
    ),

  getSharedWithMe: () => request<SharedWithMeResponse>('/shares/with-me'),

  getDevices: () => request<{ devices: Device[] }>('/devices'),
  renameDevice: (id: string, name: string) => request<Device>(`/devices/${id}`, { method: 'PATCH', body: { name } }),
  revokeDevice: (id: string) => request<void>(`/devices/${id}`, { method: 'DELETE' }),
  getDeviceLink: (code: string) => request<DeviceLinkInfo>(`/devices/link/${encodeURIComponent(code)}`),
  decideDeviceLink: (code: string, decision: 'approve' | 'deny') =>
    request<{ status: string; name: string }>(`/devices/link/${encodeURIComponent(code)}/${decision}`, { method: 'POST' }),
  getComputersFolder: () => request<{ folderId: string | null }>('/sync/computers'),
  getDesktopRelease: () => request<DesktopRelease>('/desktop/release'),

  getPreferences: () => request<PreferencesResponse>('/me/preferences'),
  putPreferences: (preferences: Record<string, unknown>) =>
    request<PreferencesResponse>('/me/preferences', { method: 'PUT', body: { preferences } }),
};
