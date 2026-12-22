import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import type { Actor } from '../../auth/actor.js';
import { CurrentActor, RequirePermission } from '../../auth/decorators.js';
import { ImportService } from './import.service.js';
import { badFile } from './read-sheet.js';
import { TEMPLATES } from './template.js';

/** Kept in memory only: the file itself is never stored. */
const SpreadsheetUpload = () =>
  UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }),
  );

/** The part of multer's file object used here */
interface Upload {
  buffer: Buffer;
}

const importSchema = z.object({
  /** The charity whose list this is, if any */
  charityId: z
    .union([z.literal(''), z.uuid()])
    .optional()
    .transform((v) => v || null),
  /** Stands for the consent box of the add form, for everyone in the file */
  consentGiven: z.literal('true'),
});

/** Bulk import of an existing list, by the super admin. */
@RequirePermission('indigents.import')
@Controller('indigents/import')
export class ImportController {
  constructor(private readonly imports: ImportService) {}

  @Get('template/:format')
  async template(
    @Param('format', { schema: z.enum(['xlsx', 'csv']) }) format: string,
    @Res() res: Response,
  ) {
    const name = `indigents-template.${format}`;
    if (format === 'xlsx') {
      const file = await this.imports.template();
      res.attachment(name).send(file);
    } else {
      res.download(name, name, { root: TEMPLATES });
    }
  }

  @Post('check')
  @HttpCode(200)
  @SpreadsheetUpload()
  check(@UploadedFile() file: Upload | undefined) {
    if (!file) throw badFile('missing');
    return this.imports.check(file.buffer);
  }

  @Post()
  @HttpCode(200)
  @SpreadsheetUpload()
  run(
    @CurrentActor() actor: Actor,
    @UploadedFile() file: Upload | undefined,
    @Body({ schema: importSchema }) body: z.infer<typeof importSchema>,
  ) {
    if (!file) throw badFile('missing');
    return this.imports.run(actor, file.buffer, body.charityId);
  }
}
