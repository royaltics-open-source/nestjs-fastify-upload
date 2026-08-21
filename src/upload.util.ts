import { createWriteStream, createReadStream } from 'node:fs';
import { mkdir, unlink, rename, stat } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { PassThrough } from 'node:stream';
import type { Multipart, MultipartFields, MultipartFile, MultipartValue } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import { UploadErrors } from './upload.errors';
import type {
  UploadOptions, UploadedFileResult, FilePayload,
  OptimizeImageOptions,
} from './upload.types';

type RequestWithBody = FastifyRequest & { body?: Record<string, unknown> };

function isMultipartValue(part: Multipart): part is MultipartValue {
  return part.type === 'field';
}

/** Extrae valores de texto de MultipartFields (ignora parts tipo file). */
export function extractMultipartFieldValues(fields?: MultipartFields): Record<string, unknown> {
  if (!fields) return {};
  const result: Record<string, unknown> = {};

  for (const [key, part] of Object.entries(fields)) {
    if (!part) continue;
    if (Array.isArray(part)) {
      const values = part.filter(isMultipartValue).map((p) => p.value);
      if (values.length === 1) result[key] = values[0];
      else if (values.length > 1) result[key] = values;
      continue;
    }
    if (isMultipartValue(part)) result[key] = part.value;
  }

  return result;
}

/** Adjunta campos no-file a req.body tras consumir el stream multipart. */
export function attachMultipartFieldsToBody(req: FastifyRequest, fields?: MultipartFields): void {
  const values = extractMultipartFieldValues(fields);
  if (!Object.keys(values).length) return;

  const request = req as RequestWithBody;
  const current = request.body && typeof request.body === 'object' && !Array.isArray(request.body)
    ? request.body
    : {};
  request.body = { ...current, ...values };
}

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const DEFAULT_MAX_SIZE = 5 * 1024 * 1024;
const MB_DIVISOR = 1024 * 1024;

async function getSharp() {
  try {
    return (await import('sharp')).default;
  } catch {
    throw new Error('sharp is required for image optimization. Install: npm install sharp');
  }
}

function resolveOptimizeOpts(options: UploadOptions): OptimizeImageOptions | undefined {
  if (options.optimizeImage === true) return {};
  if (options.optimizeImage && typeof options.optimizeImage === 'object') return options.optimizeImage;
  if (options.resizeImage) return { w: options.resizeImage.w, h: options.resizeImage.h };
  return undefined;
}

function validateFileType(ext: string, mime: string, options: UploadOptions): void {
  if (options.allowedExtensions?.length && !options.allowedExtensions.includes(ext)) {
    throw UploadErrors.extNotAllowed(ext, options.allowedExtensions);
  }
  if (options.allowedMimeTypes?.length && !options.allowedMimeTypes.includes(mime)) {
    throw UploadErrors.mimeNotAllowed(mime, options.allowedMimeTypes);
  }
}

async function collectStream(data: MultipartFile, maxFileSize: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalSize = 0;

  for await (const chunk of data.file) {
    totalSize += chunk.length;
    if (totalSize > maxFileSize) throw UploadErrors.tooLarge(maxFileSize / MB_DIVISOR);
    chunks.push(chunk);
  }
  if (data.file.truncated) throw UploadErrors.tooLarge(maxFileSize / MB_DIVISOR);

  return Buffer.concat(chunks);
}

async function optimizeBuffer(buffer: Buffer, opts: OptimizeImageOptions, mime: string): Promise<Buffer> {
  const sharp = await getSharp();
  let img = sharp(buffer);
  if (opts.w && opts.h) {
    img = img.resize(opts.w, opts.h, {
      fit: 'cover',
      position: 'center',
      withoutEnlargement: opts.withoutEnlargement ?? true,
    });
  }
  const fmt = opts.format ?? (mime.split('/')[1] as any);
  return img
    .toFormat(fmt, { quality: opts.quality ?? 80 })
    .toBuffer();
}

async function optimizeFileOnDisk(sourcePath: string, destPath: string, opts: OptimizeImageOptions, mime: string): Promise<void> {
  const sharp = await getSharp();
  const optPath = destPath + '.opt';
  let img = sharp(sourcePath);
  if (opts.w && opts.h) {
    img = img.resize(opts.w, opts.h, {
      fit: 'cover',
      position: 'center',
      withoutEnlargement: opts.withoutEnlargement ?? true,
    });
  }
  const fmt = opts.format ?? (mime.split('/')[1] as any);
  await img
    .toFormat(fmt, { quality: opts.quality ?? 80 })
    .toFile(optPath);
  await rename(optPath, destPath);
}

function sha256FromBuffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

async function sha256FromFile(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const rs = createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex')));
    rs.on('error', reject);
  });
}

function runOnFileHook(onFile: NonNullable<UploadOptions['onFile']>, buffer: Buffer, meta: {
  filename: string; mimetype: string; ext: string; size: number; checksum: string;
}): Promise<Partial<UploadedFileResult>> {
  const payload: FilePayload = {
    buffer,
    filename: meta.filename,
    mimetype: meta.mimetype,
    ext: meta.ext,
    size: meta.size,
    checksum: meta.checksum,
  };
  return onFile(payload);
}

// ── MEMORY MODE ──────────────────────────────────────────────

async function processMemoryMode(
  data: MultipartFile,
  options: {
    maxFileSize: number; onFile?: UploadOptions['onFile'];
    ext: string; mime: string; finalName: string; isImage: boolean; optimizeOpts: OptimizeImageOptions | undefined;
  },
): Promise<UploadedFileResult> {
  const { maxFileSize, onFile, ext, mime, finalName, isImage, optimizeOpts } = options;
  let buffer = await collectStream(data, maxFileSize);

  if (optimizeOpts) {
    if (!isImage) throw UploadErrors.resizeNotImage();
    buffer = await optimizeBuffer(buffer, optimizeOpts, mime);
  }

  const checksum = sha256FromBuffer(buffer);
  const size = buffer.length;
  const result: UploadedFileResult = { name: finalName, ext, size, checksum, buffer };

  if (onFile) {
    Object.assign(result, await runOnFileHook(onFile, buffer, {
      filename: finalName, mimetype: mime, ext, size, checksum,
    }));
  }

  return result;
}

// ── DISK MODE ────────────────────────────────────────────────

async function streamToTempFile(data: MultipartFile, tempPath: string, maxFileSize: number): Promise<number> {
  let finalSize = 0;
  const passThrough = new PassThrough();

  passThrough.on('data', (chunk: Buffer) => {
    finalSize += chunk.length;
    if (finalSize > maxFileSize) {
      passThrough.destroy(UploadErrors.tooLarge(maxFileSize / MB_DIVISOR));
    }
  });

  await pipeline(data.file, passThrough, createWriteStream(tempPath));

  if (data.file.truncated || finalSize > maxFileSize) {
    throw UploadErrors.tooLarge(maxFileSize / MB_DIVISOR);
  }

  return finalSize;
}

async function streamToDisk(data: MultipartFile, filePath: string, maxFileSize: number): Promise<{ size: number; checksum: string }> {
  let finalSize = 0;
  const writeStream = createWriteStream(filePath);
  const hashStream = createHash('sha256');
  const passThrough = new PassThrough();

  passThrough.on('data', (chunk) => {
    finalSize += chunk.length;
    if (finalSize > maxFileSize) {
      passThrough.destroy(UploadErrors.tooLarge(maxFileSize / MB_DIVISOR));
    } else {
      hashStream.update(chunk);
    }
  });

  await pipeline(data.file, passThrough, writeStream);

  if (data.file.truncated || finalSize > maxFileSize) {
    throw UploadErrors.tooLarge(maxFileSize / MB_DIVISOR);
  }

  return { size: finalSize, checksum: hashStream.digest('hex') };
}

async function processDiskMode(
  data: MultipartFile,
  options: Required<Pick<UploadOptions, 'dest' | 'maxFileSize'>> & {
    ext: string; mime: string; finalName: string; filePath: string; isImage: boolean; optimizeOpts: OptimizeImageOptions | undefined;
  },
): Promise<UploadedFileResult> {
  const { dest, maxFileSize, ext, mime, finalName, filePath, isImage, optimizeOpts } = options;
  await mkdir(dest, { recursive: true });

  const tempPath = filePath + '.original';

  try {
    if (optimizeOpts) {
      if (!isImage) throw UploadErrors.resizeNotImage();

      const streamSize = await streamToTempFile(data, tempPath, maxFileSize);
      await optimizeFileOnDisk(tempPath, filePath, optimizeOpts, mime);

      const [checksum, stats] = await Promise.all([
        sha256FromFile(filePath),
        stat(filePath),
      ]);

      await unlink(tempPath).catch(() => {});

      return { name: finalName, path: filePath, ext, size: stats.size, checksum };
    }

    const { size, checksum } = await streamToDisk(data, filePath, maxFileSize);
    return { name: finalName, path: filePath, ext, size, checksum };
  } catch (error) {
    await unlink(filePath).catch(() => {});
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

// ── ORCHESTRATOR ─────────────────────────────────────────────

async function processFile(
  data: MultipartFile,
  options: UploadOptions,
): Promise<UploadedFileResult> {
  const {
    dest: rawDest,
    storage = 'disk',
    maxFileSize = DEFAULT_MAX_SIZE,
    allowedExtensions,
    allowedMimeTypes,
    onFile,
  } = options;

  const ext = extname(data.filename).toLowerCase();
  const mime = data.mimetype;
  validateFileType(ext, mime, { allowedExtensions, allowedMimeTypes });

  const finalName = `${randomUUID()}${ext}`;
  const optimizeOpts = resolveOptimizeOpts(options);

  if (storage === 'memory') {
    return processMemoryMode(data, {
      maxFileSize, onFile, ext, mime, finalName,
      isImage: IMAGE_MIMES.has(mime),
      optimizeOpts,
    });
  }

  const dest = rawDest ?? tmpdir();
  const filePath = join(dest, finalName);

  return processDiskMode(data, {
    dest, maxFileSize, ext, mime, finalName, filePath,
    isImage: IMAGE_MIMES.has(mime),
    optimizeOpts,
  });
}

export async function uploadSingle(
  req: FastifyRequest,
  expectedField?: string,
  options: UploadOptions = { dest: tmpdir() },
): Promise<UploadedFileResult> {
  const data = await req.file({
    limits: { fileSize: options.maxFileSize ?? DEFAULT_MAX_SIZE },
  });

  if (!data) throw UploadErrors.missing();
  if (expectedField && data.fieldname !== expectedField) throw UploadErrors.missing();

  // Leer fields DESPUÉS de consumir el stream para no perder keys que vengan tras el file.
  const result = await processFile(data, options);
  attachMultipartFieldsToBody(req, data.fields);
  return result;
}

export async function uploadMultiple(
  req: FastifyRequest,
  expectedField?: string,
  options: UploadOptions = { dest: tmpdir() },
): Promise<UploadedFileResult[]> {
  const max = options.maxFiles ?? 10;
  const results: UploadedFileResult[] = [];
  let lastFields: MultipartFields | undefined;

  const files = req.files({
    limits: { fileSize: options.maxFileSize ?? DEFAULT_MAX_SIZE },
  });

  for await (const data of files) {
    if (expectedField && data.fieldname !== expectedField) {
      // Drenar el stream para no colgar el iterator; conservar fields parseados.
      data.file.resume();
      lastFields = data.fields;
      continue;
    }
    if (results.length >= max) throw UploadErrors.tooManyFiles(max);
    results.push(await processFile(data, options));
    lastFields = data.fields;
  }

  if (!results.length) throw UploadErrors.missing();

  attachMultipartFieldsToBody(req, lastFields);
  return results;
}
