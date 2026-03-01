import { createWriteStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { PassThrough } from 'node:stream';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import { UploadErrors } from './upload.errors';
import type { UploadOptions, UploadedFileResult } from './upload.types';

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const DEFAULT_MAX_SIZE = 5 * 1024 * 1024; // 5MB
const MB_DIVISOR = 1024 * 1024;

async function processFile(
  data: MultipartFile,
  options: UploadOptions,
): Promise<UploadedFileResult> {
  const { dest, maxFileSize = DEFAULT_MAX_SIZE, allowedExtensions, allowedMimeTypes, resizeImage } = options;
  const ext = extname(data.filename).toLowerCase();
  const mime = data.mimetype;

  if (allowedExtensions?.length && !allowedExtensions.includes(ext)) {
    throw UploadErrors.extNotAllowed(ext, allowedExtensions);
  }

  if (allowedMimeTypes?.length && !allowedMimeTypes.includes(mime)) {
    throw UploadErrors.mimeNotAllowed(mime, allowedMimeTypes);
  }

  await mkdir(dest, { recursive: true });

  const finalName = `${randomUUID()}${ext}`;
  const filePath = join(dest, finalName);
  const isImage = IMAGE_MIMES.has(mime);

  let finalSize = 0;
  let finalChecksum = '';

  try {
    if (resizeImage) {
      if (!isImage) throw UploadErrors.resizeNotImage();

      const chunks: Buffer[] = [];
      let totalSize = 0;

      for await (const chunk of data.file) {
        totalSize += chunk.length;
        if (totalSize > maxFileSize) throw UploadErrors.tooLarge(maxFileSize / MB_DIVISOR);
        chunks.push(chunk);
      }

      if (data.file.truncated) throw UploadErrors.tooLarge(maxFileSize / MB_DIVISOR);

      const buffer = Buffer.concat(chunks);
      
      // Dynamic import to minimize memory footprint when resize is not used (lazy loading)
      const { Jimp } = await import('jimp');
      const image = await Jimp.read(buffer as unknown as Buffer);
      image.cover({ w: resizeImage.w, h: resizeImage.h });
      const finalBuffer = await image.getBuffer(mime as any) as unknown as Buffer;

      finalSize = finalBuffer.length;
      finalChecksum = createHash('sha256').update(finalBuffer).digest('hex');

      const writeStream = createWriteStream(filePath);
      writeStream.write(finalBuffer);
      writeStream.end();

      await new Promise((resolve, reject) => {
        writeStream.on('finish', resolve);
        writeStream.on('error', reject);
      });
    } else {
      // High-performance direct-to-disk streaming processing without holding the file into RAM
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

      // Verify multipart payload size constraint reached via truncation limits or chunk measurement
      if (data.file.truncated || finalSize > maxFileSize) {
        throw UploadErrors.tooLarge(maxFileSize / MB_DIVISOR);
      }

      finalChecksum = hashStream.digest('hex');
    }

    return {
      name: finalName,
      path: filePath,
      ext,
      size: finalSize,
      checksum: finalChecksum,
    };
  } catch (error) {
    // Graceful error handling: Clean up any partial artifacts to avoid space leakage
    await unlink(filePath).catch(() => {});
    throw error;
  }
}

export async function uploadSingle(
  req: FastifyRequest,
  expectedField?: string,
  options: UploadOptions = { dest: './' },
): Promise<UploadedFileResult> {
  const data = await req.file({
    limits: { fileSize: options.maxFileSize ?? DEFAULT_MAX_SIZE },
  });

  if (!data) throw UploadErrors.missing();
  if (expectedField && data.fieldname !== expectedField) throw UploadErrors.missing();

  return processFile(data, options);
}

export async function uploadMultiple(
  req: FastifyRequest,
  expectedField?: string,
  options: UploadOptions = { dest: './' },
): Promise<UploadedFileResult[]> {
  const max = options.maxFiles ?? 10;
  const results: UploadedFileResult[] = [];

  const files = req.files({
    limits: { fileSize: options.maxFileSize ?? DEFAULT_MAX_SIZE },
  });

  for await (const data of files) {
    if (expectedField && data.fieldname !== expectedField) continue;
    if (results.length >= max) throw UploadErrors.tooManyFiles(max);
    results.push(await processFile(data, options));
  }

  if (!results.length) throw UploadErrors.missing();

  return results;
}
