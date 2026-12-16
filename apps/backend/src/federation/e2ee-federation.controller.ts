import {
  Controller,
  Get,
  HttpStatus,
  Param,
  Query,
  Req,
  Res,
  type StreamableFile,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Actor } from '../actors/actor.entity.js';
import { AppException } from '../common/app.exception.js';
import type { EnvelopeInput } from '../e2ee/e2ee.schemas.js';
import {
  type AccountRecordView,
  accountRecordViewSchema,
  envelopeViewSchema,
} from '../e2ee/e2ee.views.js';
import { OpaqueFiles } from '../media/opaque-files.js';
import { ApiRoute } from '../openapi/api-route.js';
import {
  type CatchUpPage,
  catchUpPageSchema,
  type CatchUpQuery,
  catchUpQuerySchema,
  fileIdParamSchema,
  keyIdParamSchema,
  type KeyRecordQuery,
  keyRecordQuerySchema,
  usernameParamSchema,
} from './e2ee-federation.schemas.js';
import { E2eeFederation } from './e2ee-federation.service.js';
import { SignedRequests } from './signed-requests.js';

const BETWEEN_SERVERS =
  'For other Pletyvo servers, not for the web app (federation, not part of this API; docs/urls.md): the request carries an HTTP Signature by the key of the actor who asks, as servers sign what they fetch.';

const errors = (notFound: string) => ({
  [HttpStatus.UNAUTHORIZED]: {
    SIGNATURE_REQUIRED:
      'The request has no valid HTTP Signature by an actor of another server.',
  },
  [HttpStatus.NOT_FOUND]: { NOT_FOUND: notFound },
});

/**
 * What other Pletyvo servers ask this one for encrypted messages
 * (docs/urls.md), outside the client API: each request is signed by the
 * actor it is for, and what that actor may not have is not there. No
 * answer is for anyone else, so none may be kept by a shared cache.
 */
@Controller({ path: 'e2ee', version: VERSION_NEUTRAL })
export class E2eeFederationController {
  constructor(
    private readonly signed: SignedRequests,
    private readonly e2ee: E2eeFederation,
    private readonly files: OpaqueFiles,
  ) {}

  @ApiRoute({
    summary: 'A person’s key record, for another server',
    description: `${BETWEEN_SERVERS} The public keys of a person of this server, signed by their device: what someone on the asking server needs to write to them. Public keys only.`,
    access: 'public',
    response: {
      description: 'The record.',
      schema: accountRecordViewSchema,
    },
    errors: errors(
      'No such person here that other servers may see, they have not turned encrypted messages on, they blocked who asks, or that key version is not for who asks.',
    ),
  })
  @Get('keys/:username')
  async keyRecord(
    @Param('username', { schema: usernameParamSchema }) username: string,
    @Query({ schema: keyRecordQuerySchema }) query: KeyRecordQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccountRecordView> {
    const signer = await this.signer(req, res);
    return this.e2ee.keyRecord(signer, username, query.version);
  }

  @ApiRoute({
    summary: 'A chat key, for the other person’s server',
    description: `${BETWEEN_SERVERS} The envelope of a chat key, wrapped to the two people of its conversation: a message that arrived names it. Only their devices open it.`,
    access: 'public',
    response: { description: 'The envelope.', schema: envelopeViewSchema },
    errors: errors(
      'No such chat key, or who asks is not the other person of its conversation, or is blocked by them.',
    ),
  })
  @Get('chat-keys/:keyId')
  async chatKey(
    @Param('keyId', { schema: keyIdParamSchema }) keyId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<EnvelopeInput> {
    const signer = await this.signer(req, res);
    return this.e2ee.chatKey(signer, keyId);
  }

  @ApiRoute({
    summary: 'What a person sent who asks, for a server that missed some',
    description: `${BETWEEN_SERVERS} The encrypted messages the person sent the actor who asks, oldest first, in pages: a server asks from where it got to and stores what never reached it. A deleted message is listed, empty.`,
    access: 'public',
    response: { description: 'A page.', schema: catchUpPageSchema },
    errors: errors(
      'No such person here, no conversation between them and who asks, or they blocked who asks.',
    ),
  })
  @Get('outbox/:username')
  async outbox(
    @Param('username', { schema: usernameParamSchema }) username: string,
    @Query({ schema: catchUpQuerySchema }) query: CatchUpQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CatchUpPage> {
    const signer = await this.signer(req, res);
    return this.e2ee.outbox(signer, username, query);
  }

  @ApiRoute({
    summary: 'An encrypted file of a message, for the other person’s server',
    description: `${BETWEEN_SERVERS} The ciphertext of a file a person of this server sent, by the id its message names: the other server fetches it when its person first asks for the file, and keeps a copy of its own.`,
    access: 'public',
    response: {
      description: 'The ciphertext.',
      contentType: 'application/octet-stream',
    },
    errors: errors(
      'No such file, its message was deleted, or who asks is not the other person of its conversation, or is blocked by them.',
    ),
  })
  @Get('files/:attachmentId')
  async file(
    @Param('attachmentId', { schema: fileIdParamSchema }) attachmentId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | undefined> {
    const signer = await this.signer(req, res);
    const storageKey = await this.e2ee.file(signer, attachmentId);
    return this.files.serve(storageKey, req, res, 'private');
  }

  /**
   * The actor of another server who signed the request, or a 401. The
   * answer, whatever it will be, is marked as for them alone first.
   */
  private async signer(req: Request, res: Response): Promise<Actor> {
    res.setHeader('Cache-Control', 'private');
    const signer = await this.signed.signer(req);
    if (!signer)
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'SIGNATURE_REQUIRED',
        'errors.federation.signatureRequired',
      );
    return signer;
  }
}
