import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import type { Request } from 'express';
import { type Client, requireUploadConsent } from '../auth/client.js';
import { DocumentsService } from './documents.service.js';

/**
 * A client's own documents. Every route needs an API key with
 * `documents:upload` and a recorded consent (`npm run keys`).
 *
 *   curl -X POST "$API/documents?filename=contrato.pdf" \
 *     -H "Authorization: Bearer $KEY" -H "Content-Type: application/pdf" \
 *     --data-binary @contrato.pdf
 */
@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  /** The file is the body (PDF or XML); `retentionDays` keeps it, else it goes after the first read. */
  @Post()
  create(
    @CurrentUser() client: Client,
    @Req() req: Request,
    @Query('filename') filename?: string,
    @Query('retentionDays') retentionDays?: string,
  ) {
    const owner = requireUploadConsent(client);
    if (!Buffer.isBuffer(req.body)) {
      throw new BadRequestException(
        'Send the file as the body, with Content-Type application/pdf or application/xml.',
      );
    }
    return this.documents.create({
      keyId: owner.keyId,
      filename: filename?.trim() || 'document',
      bytes: new Uint8Array(req.body),
      retentionDays:
        retentionDays === undefined ? undefined : Number(retentionDays),
    });
  }

  @Get()
  list(@CurrentUser() client: Client) {
    return this.documents.list(requireUploadConsent(client).keyId);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @CurrentUser() client: Client,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    const owner = requireUploadConsent(client);
    if (!(await this.documents.delete(id, owner.keyId))) {
      throw new NotFoundException(`Document ${id} was not found.`);
    }
  }
}
