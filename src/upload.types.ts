export type UploadStorage = 'disk' | 'memory';

export interface FilePayload {
  buffer: Buffer;
  filename: string;
  mimetype: string;
  ext: string;
  size: number;
  checksum: string;
}

export interface UploadProvider {
  readonly name: string;
  upload(file: FilePayload): Promise<Record<string, any>>;
  delete?(id: string): Promise<void>;
}

export interface OptimizeImageOptions {
  w?: number;
  h?: number;
  quality?: number;
  format?: 'jpeg' | 'png' | 'webp' | 'avif';
  withoutEnlargement?: boolean;
}

export interface UploadOptions {
  dest?: string;
  storage?: UploadStorage;
  maxFileSize?: number;
  allowedExtensions?: string[];
  allowedMimeTypes?: string[];
  /** @deprecated Use optimizeImage instead */
  resizeImage?: { w: number; h: number };
  optimizeImage?: boolean | OptimizeImageOptions;
  maxFiles?: number;
  onFile?: (file: FilePayload) => Promise<Partial<UploadedFileResult>>;
}

export interface UploadedFileResult {
  name: string;
  path?: string;
  ext: string;
  size: number;
  checksum: string;
  buffer?: Buffer;
  url?: string;
  providerResult?: Record<string, any>;
}
