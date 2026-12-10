import { Controller, Get, HttpStatus } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  TypeOrmHealthIndicator,
} from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiRoute } from '../openapi/api-route.js';
import { healthSchema } from './health.views.js';

@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly database: TypeOrmHealthIndicator,
  ) {}

  @ApiRoute({
    summary: 'Whether the server can serve',
    description:
      'For load balancers and uptime checks: 200 when the database answers, 503 when it does not or while the server shuts down. Not rate limited.',
    access: 'public',
    rateLimited: false,
    response: { description: 'The server can serve.', schema: healthSchema },
    errors: {
      [HttpStatus.SERVICE_UNAVAILABLE]: {
        SERVICE_UNAVAILABLE:
          'The database did not answer, or the server is shutting down.',
      },
    },
  })
  // Terminus's own OpenAPI entry describes a body HttpErrorFilter replaces.
  @HealthCheck({ swaggerDocumentation: false })
  @Get()
  check() {
    return this.health.check([
      () => this.database.pingCheck('database').withTimeout(1000),
    ]);
  }
}
