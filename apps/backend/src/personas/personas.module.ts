import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsModule } from '../actors/actors.module.js';
import { ClockModule } from '../common/clock.js';
import { GroupsModule } from '../groups/groups.module.js';
import { InstanceModule } from '../instance/instance.module.js';
import { MediaModule } from '../media/media.module.js';
import { ProfileAppearance } from '../profiles/profile-appearance.entity.js';
import { ProfilesModule } from '../profiles/profiles.module.js';
import { Persona } from './persona.entity.js';
import { PersonaPolicy } from './persona.policy.js';
import { PersonasController } from './personas.controller.js';
import { PersonasService } from './personas.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Persona, ProfileAppearance, Actor]),
    ActorsModule,
    ClockModule,
    GroupsModule,
    InstanceModule,
    MediaModule,
    ProfilesModule,
  ],
  controllers: [PersonasController],
  providers: [PersonasService, PersonaPolicy],
  exports: [PersonasService],
})
export class PersonasModule {}
