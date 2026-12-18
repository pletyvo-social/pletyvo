import { Controller, UseGuards } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { AdminGuard } from './admin.guard.js';

/**
 * What this server's administrators do to its people. Every route is behind
 * `AdminGuard`, set here once for the class (a test checks that no route
 * under `/admin` goes without it); `@Can.Anyone()` lets the authorization
 * guard hand the decision to it.
 */
@Controller('admin')
@UseGuards(AdminGuard)
@Can.Anyone()
export class ModerationController {}
