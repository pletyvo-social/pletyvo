import {
  Controller,
  Get,
  Header,
  HttpStatus,
  NotFoundException,
  Param,
  Redirect,
  Req,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Env } from '../config/env.schema.js';
import { localNameFormatSchema } from '../instance/local-name.js';
import { ApiRoute } from '../openapi/api-route.js';
import { postIdParamSchema } from '../posts/post.schemas.js';

const AS_ACTIVITYPUB =
  'Asked for `application/activity+json` or `application/ld+json`, the same address answers with the ActivityPub document instead (federation, not part of this API; docs/urls.md).';

const location = {
  Location: { description: 'The page in the web app.' },
};

const notFound = {
  [HttpStatus.NOT_FOUND]: {
    NOT_FOUND:
      'Asked for ActivityPub, and there is none here that other servers may see.',
  },
};

/**
 * The web app's page, for a browser. A client that prefers ActivityPub got
 * here only because Fedify had nothing to answer: a 404, not a page.
 */
function page(req: Request, url: string): { url: string } {
  const pages = ['text/html', 'application/xhtml+xml'];
  const preferred = req.accepts([
    ...pages,
    'application/activity+json',
    'application/ld+json',
    'application/json',
  ]);
  if (preferred && !pages.includes(preferred)) throw new NotFoundException();
  return { url };
}

const nameParam = localNameFormatSchema.describe(
  'A username or group slug, as in the address (lower case).',
);

/**
 * The canonical addresses of people, groups and posts (docs/urls.md),
 * opened in a browser. Fedify answers them for ActivityPub clients
 * (FederationService.middleware) and lets other requests through to here,
 * which send them to the web app. Nothing is looked up: the web app shows
 * what the visitor may see, or that there is nothing.
 */
@Controller({ version: VERSION_NEUTRAL })
export class FederationPagesController {
  private readonly frontend: string;

  constructor(config: ConfigService<Env, true>) {
    this.frontend = config.get('FRONTEND_ORIGIN', { infer: true });
  }

  @ApiRoute({
    summary: 'A person’s address, in a browser',
    description: `Redirects to the profile in the web app. ${AS_ACTIVITYPUB}`,
    access: 'public',
    response: {
      status: HttpStatus.FOUND,
      description: 'To `{FRONTEND_ORIGIN}/u/{username}`.',
      headers: location,
    },
    errors: notFound,
  })
  @Get('users/:username')
  @Redirect()
  @Header('Vary', 'Accept')
  person(
    @Req() req: Request,
    @Param('username', { schema: nameParam }) username: string,
  ) {
    return page(req, `${this.frontend}/u/${username}`);
  }

  @ApiRoute({
    summary: 'A group’s address, in a browser',
    description: `Redirects to the group in the web app. ${AS_ACTIVITYPUB}`,
    access: 'public',
    response: {
      status: HttpStatus.FOUND,
      description: 'To `{FRONTEND_ORIGIN}/g/{slug}`.',
      headers: location,
    },
    errors: notFound,
  })
  @Get('groups/:slug')
  @Redirect()
  @Header('Vary', 'Accept')
  group(
    @Req() req: Request,
    @Param('slug', { schema: nameParam }) slug: string,
  ) {
    return page(req, `${this.frontend}/g/${slug}`);
  }

  @ApiRoute({
    summary: 'A persona’s address, in a browser',
    description: `Redirects to the persona's page in the web app. ${AS_ACTIVITYPUB}`,
    access: 'public',
    response: {
      status: HttpStatus.FOUND,
      description: 'To `{FRONTEND_ORIGIN}/persona/{name}`.',
      headers: location,
    },
    errors: notFound,
  })
  @Get('personas/:name')
  @Redirect()
  @Header('Vary', 'Accept')
  persona(
    @Req() req: Request,
    @Param('name', { schema: nameParam }) name: string,
  ) {
    return page(req, `${this.frontend}/persona/${name}`);
  }

  @ApiRoute({
    summary: 'A post’s address, in a browser',
    description: `Redirects to the post in the web app. ${AS_ACTIVITYPUB}`,
    access: 'public',
    response: {
      status: HttpStatus.FOUND,
      description: 'To `{FRONTEND_ORIGIN}/p/{id}`.',
      headers: location,
    },
    errors: notFound,
  })
  @Get('posts/:id')
  @Redirect()
  @Header('Vary', 'Accept')
  post(
    @Req() req: Request,
    @Param('id', { schema: postIdParamSchema }) id: string,
  ) {
    return page(req, `${this.frontend}/p/${id}`);
  }
}
