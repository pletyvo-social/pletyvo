import {
  Injectable,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { FederationBlocks } from './federation-blocks.service.js';
import { installOutboundGuard } from './outbound-guard.js';

/** While the app runs, no `fetch` of its process reaches a blocked server. */
@Injectable()
export class OutboundGuard implements OnModuleInit, OnApplicationShutdown {
  private uninstall: (() => void) | undefined;

  constructor(private readonly blocks: FederationBlocks) {}

  onModuleInit(): void {
    this.uninstall = installOutboundGuard((host) =>
      this.blocks.isBlocked(host),
    );
  }

  onApplicationShutdown(): void {
    this.uninstall?.();
  }
}
