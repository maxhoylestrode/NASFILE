export interface AuthUser {
  id: string;
  email: string;
  isAdmin: boolean;
}

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
  rootFolderId: string;
}

export interface RefreshResponse {
  accessToken: string;
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  isRoot: boolean;
  /** Custom look, keys from lib/folderStyles.tsx; null = default. */
  icon?: string | null;
  color?: string | null;
  /** 'computers' for the My Computers folder. */
  system?: 'computers' | null;
  /** Set on a device's own folder under Computers. */
  deviceId?: string | null;
  version?: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  /** Only on your own listings: present when the item is shared. */
  sharing?: SharingBadge;
}

export interface SharingBadge {
  /** Has an "anyone with the link" link. */
  link: boolean;
  /** Number of people it's shared with. */
  people: number;
}

export type FileStatus = 'pending' | 'complete';

export interface DriveFile {
  id: string;
  name: string;
  folderId: string;
  mimeType: string | null;
  sizeBytes: number;
  status: FileStatus;
  version?: number;
  contentHash?: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  sharing?: SharingBadge;
}

export interface FolderCrumb {
  id: string;
  name: string;
  isRoot: boolean;
}

export interface FolderContents {
  folder: Folder;
  /** Root-most first, ending with `folder`. Cut at the shared folder for non-owners. Absent on older servers. */
  ancestors?: FolderCrumb[];
  subfolders: Folder[];
  files: DriveFile[];
}

export interface InitiateUploadResponse {
  /** True for empty files: stored immediately, no parts to upload. */
  completed?: boolean;
  file?: DriveFile;
  fileId: string;
  uploadId: string;
  partSize: number;
  totalParts: number;
  parts: { partNumber: number; url: string }[];
  expiresInSeconds: number;
}

export interface ResumeUploadResponse {
  fileId: string;
  uploadId: string;
  partSize: number;
  totalParts: number;
  uploadedParts: { partNumber: number; eTag: string }[];
  missingParts: { partNumber: number; url: string }[];
  expiresInSeconds: number;
}

export interface DownloadUrlResponse {
  url: string;
  expiresInSeconds: number;
}

export interface ThumbnailUrlResponse {
  url: string | null;
  status: 'ready' | 'unavailable' | 'unsupported' | 'failed';
}

export interface CreateInviteResponse {
  id: string;
  token: string;
  email: string | null;
  expiresAt: string;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}

export interface StorageUsage {
  usedBytes: number;
}

export interface TrashContents {
  folders: Folder[];
  files: DriveFile[];
}

export interface ShareResource {
  id: string;
  resourceType: 'folder' | 'file';
  resourceId: string;
  sharedWithEmail: string;
  createdAt: string;
}

export interface UserShare {
  id: string;
  email: string;
  createdAt: string;
}

export interface ListSharesResponse {
  userShares: UserShare[];
  hasPublicLink: boolean;
  publicLink: ShareLink | null;
}

/** An "anyone with the link" link, as its owner sees it. */
export interface ShareLink {
  /** Download page, the one to paste in Discord. Null for old hash-only links. */
  url: string | null;
  /** Straight to the file, for <img>/<iframe> embeds. */
  rawUrl: string | null;
  copyable: boolean;
  expiresAt: string | null;
  expired: boolean;
  downloadCount: number;
  createdAt: string;
}

export interface PublicBrand {
  appName: string;
  tagline: string | null;
  logo: string | null;
  accent: string | null;
}

export interface PublicFileInfo {
  id: string;
  name: string;
  mimeType: string | null;
  sizeBytes: number;
  updatedAt: string;
}

export interface PublicFolderInfo {
  id: string;
  name: string;
  updatedAt: string;
  icon?: string | null;
  color?: string | null;
}

export type PublicLinkInfo = {
  brand: PublicBrand;
  link: { expiresAt: string | null; downloadCount: number };
} & (
  | { kind: 'file'; file: PublicFileInfo }
  | {
      kind: 'folder';
      folder: PublicFolderInfo & {
        path: { id: string; name: string }[];
        subfolders: PublicFolderInfo[];
        files: PublicFileInfo[];
        totalFiles: number;
        totalBytes: number;
      };
    }
);

export interface SharedWithMeFolder extends Folder {
  ownerEmail: string;
}

export interface SharedWithMeFile extends DriveFile {
  ownerEmail: string;
}

export interface SharedWithMeResponse {
  folders: SharedWithMeFolder[];
  files: SharedWithMeFile[];
}

export interface PreferencesResponse {
  preferences: Record<string, unknown> | null;
  updatedAt: string | null;
}

export interface Device {
  id: string;
  name: string;
  platform: string;
  createdAt: string;
  lastSeenAt: string | null;
  revoked: boolean;
  current: boolean;
}

export interface DeviceLinkInfo {
  code: string;
  name: string;
  platform: string;
  expiresAt: string;
}

// RackNAS desktop app downloads (GET /desktop/release)
export type DesktopPlatform = 'windows' | 'macos' | 'linux';
export interface DesktopInstaller {
  name: string;
  url: string;
  sizeBytes: number;
  label: string;
}
export interface DesktopRelease {
  available: boolean;
  version: string | null;
  releaseUrl: string | null;
  installers: Record<DesktopPlatform, DesktopInstaller[]>;
  docsUrl: string | null;
}

// Downloading folders / several items (POST /downloads/zip, /downloads/manifest)
export interface DownloadSelection {
  folderIds: string[];
  fileIds: string[];
}
export interface DownloadManifest {
  /** Folders to create, relative to the destination, e.g. "Photos/", "Photos/2024/". */
  dirs: string[];
  files: { path: string; fileId: string; sizeBytes: number }[];
  totalBytes: number;
}
