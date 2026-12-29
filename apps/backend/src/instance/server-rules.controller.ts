import { Body, Controller, HttpStatus, Put, UseGuards } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { AdminGuard } from '../moderation/admin.guard.js';
import { ApiRoute } from '../openapi/api-route.js';
import type { User } from '../users/user.entity.js';
import {
  type ServerRulesInput,
  serverRulesInputSchema,
} from './server-rules.schemas.js';
import { ServerRules } from './server-rules.service.js';
import {
  type ServerRulesView,
  serverRulesViewSchema,
} from './instance.views.js';

/**
 * The server's rules, for its administrators to write (the Rules tab);
 * everyone reads them in `GET /instance`. Behind `AdminGuard`, as every
 * route under `/admin`.
 */
@Controller('admin')
@UseGuards(AdminGuard)
@Can.Anyone()
export class ServerRulesController {
  constructor(private readonly rules: ServerRules) {}

  @ApiRoute({
    summary: "Write the server's rules",
    description:
      'Published at once in `GET /instance`, where people read them before signing up. Whoever has signed up already is not asked to accept them again.',
    response: {
      description: 'The rules as stored.',
      schema: serverRulesViewSchema,
    },
    errors: {
      [HttpStatus.FORBIDDEN]: {
        ADMIN_ONLY: "The user isn't one of this server's administrators.",
      },
    },
  })
  @Put('rules')
  async replace(
    @CurrentUser() admin: User,
    @Body({ schema: serverRulesInputSchema }) { rules }: ServerRulesInput,
  ): Promise<ServerRulesView> {
    await this.rules.replace(admin, rules);
    return { rules };
  }
}
