import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InstanceModule } from '../instance/instance.module.js';
import { ActorKey } from './actor-key.entity.js';
import { Actor } from './actor.entity.js';
import { ActorsService } from './actors.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([Actor, ActorKey]), InstanceModule],
  providers: [ActorsService],
  exports: [ActorsService],
})
export class ActorsModule {}
