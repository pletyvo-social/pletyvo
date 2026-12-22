import {
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { AdminGuard } from '../moderation/admin.guard.js';
import { ApiRoute } from '../openapi/api-route.js';
import type { User } from '../users/user.entity.js';
import {
  blockedDomainParamSchema,
  type BlockedDomainsQuery,
  blockedDomainsQuerySchema,
} from './federation-blocks.schemas.js';
import { FederationBlocks } from './federation-blocks.service.js';
import {
  type BlockedDomainPage,
  blockedDomainPageSchema,
  type BlockedDomainView,
  blockedDomainViewSchema,
} from './federation-blocks.views.js';

const ADMIN_ONLY = {
  ADMIN_ONLY: "The user isn't one of this server's administrators.",
};

/**
 * Servers blocked by domain, for this server's administrators (the
 * Federations tab). Behind `AdminGuard`, as every route under `/admin`.
 */
@Controller('admin')
@UseGuards(AdminGuard)
@Can.Anyone()
export class FederationBlocksController {
  constructor(private readonly blocks: FederationBlocks) {}

  @ApiRoute({
    summary: 'Servers blocked by domain',
    description: 'In order of their domain.',
    response: {
      description: 'A page of rules.',
      schema: blockedDomainPageSchema,
    },
    errors: { [HttpStatus.FORBIDDEN]: ADMIN_ONLY },
  })
  @Get('federation/blocks')
  list(
    @Query({ schema: blockedDomainsQuerySchema }) query: BlockedDomainsQuery,
  ): Promise<BlockedDomainPage> {
    return this.blocks.list(query);
  }

  @ApiRoute({
    summary: 'Block a domain and every address under it',
    description:
      'From then on nothing signed by a server under it is taken, and nothing is sent to it or fetched from it. What is already stored from it stays. Blocking a domain already blocked changes nothing.',
    response: { description: 'The rule.', schema: blockedDomainViewSchema },
    errors: {
      [HttpStatus.BAD_REQUEST]: {
        FEDERATION_DOMAIN_OWN: "The rule would cover this server's own host.",
      },
      [HttpStatus.FORBIDDEN]: ADMIN_ONLY,
    },
  })
  @Put('federation/blocks/:domain')
  block(
    @CurrentUser() admin: User,
    @Param('domain', { schema: blockedDomainParamSchema }) domain: string,
  ): Promise<BlockedDomainView> {
    return this.blocks.block(admin, domain);
  }

  @ApiRoute({
    summary: 'Unblock a domain',
    description:
      'Servers under it reach this one again, and it reaches them. Unblocking a domain not blocked changes nothing.',
    response: { status: HttpStatus.NO_CONTENT, description: 'Not blocked.' },
    errors: { [HttpStatus.FORBIDDEN]: ADMIN_ONLY },
  })
  @Delete('federation/blocks/:domain')
  async unblock(
    @CurrentUser() admin: User,
    @Param('domain', { schema: blockedDomainParamSchema }) domain: string,
  ): Promise<void> {
    await this.blocks.unblock(admin, domain);
  }
}
