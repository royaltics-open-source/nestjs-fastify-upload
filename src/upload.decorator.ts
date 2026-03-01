import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

/**
 * Extracts the single uploaded file processed by FileInterceptor
 */
export const UploadFile = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<FastifyRequest>();
    return (req as any).uploadedFile;
  },
);

/**
 * Extracts the multiple uploaded files processed by FilesInterceptor or AnyFilesInterceptor
 */
export const UploadFiles = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<FastifyRequest>();
    return (req as any).uploadedFiles;
  },
);
