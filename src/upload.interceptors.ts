import {
  CallHandler,
  ExecutionContext,
  Injectable,
  mixin,
  NestInterceptor,
  Type,
  BadRequestException,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Observable } from 'rxjs';
import { uploadSingle, uploadMultiple } from './upload.util';
import type { UploadOptions } from './upload.types';

export function FileInterceptor(
  fieldName: string,
  options?: UploadOptions,
): Type<NestInterceptor> {
  @Injectable()
  class MixinFileInterceptor implements NestInterceptor {
    async intercept(
      context: ExecutionContext,
      next: CallHandler,
    ): Promise<Observable<any>> {
      const ctx = context.switchToHttp();
      const req = ctx.getRequest<FastifyRequest>();

      if (!req.isMultipart || !req.isMultipart()) {
        throw new BadRequestException('Request must be multipart/form-data');
      }

      const file = await uploadSingle(req, fieldName, options);
      (req as any).uploadedFile = file;

      return next.handle();
    }
  }

  return mixin(MixinFileInterceptor);
}

export function FilesInterceptor(
  fieldName: string,
  options?: UploadOptions,
): Type<NestInterceptor> {
  @Injectable()
  class MixinFilesInterceptor implements NestInterceptor {
    async intercept(
      context: ExecutionContext,
      next: CallHandler,
    ): Promise<Observable<any>> {
      const ctx = context.switchToHttp();
      const req = ctx.getRequest<FastifyRequest>();

      if (!req.isMultipart || !req.isMultipart()) {
        throw new BadRequestException('Request must be multipart/form-data');
      }

      const files = await uploadMultiple(req, fieldName, options);
      (req as any).uploadedFiles = files;

      return next.handle();
    }
  }

  return mixin(MixinFilesInterceptor);
}

export function AnyFilesInterceptor(
  options?: UploadOptions,
): Type<NestInterceptor> {
  @Injectable()
  class MixinAnyFilesInterceptor implements NestInterceptor {
    async intercept(
      context: ExecutionContext,
      next: CallHandler,
    ): Promise<Observable<any>> {
      const ctx = context.switchToHttp();
      const req = ctx.getRequest<FastifyRequest>();

      if (!req.isMultipart || !req.isMultipart()) {
        throw new BadRequestException('Request must be multipart/form-data');
      }

      const files = await uploadMultiple(req, undefined, options);
      (req as any).uploadedFiles = files;

      return next.handle();
    }
  }

  return mixin(MixinAnyFilesInterceptor);
}
