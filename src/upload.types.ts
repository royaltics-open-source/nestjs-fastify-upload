export interface UploadedFileResult {
  name: string;
  path: string;
  ext: string;
  size: number;
  checksum: string;
}

export interface UploadOptions {
  dest: string;
  maxFileSize?: number;
  allowedExtensions?: string[];
  allowedMimeTypes?: string[];
  resizeImage?: { w: number; h: number };
  maxFiles?: number;
}
