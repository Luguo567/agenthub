import { Module } from '@nestjs/common';
import { CatalogService } from './catalog.service';
import { AgentsController } from './agents.controller';

@Module({
  controllers: [AgentsController],
  providers: [CatalogService],
})
export class CatalogModule {}
