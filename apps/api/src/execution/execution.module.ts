import { Module } from '@nestjs/common';
import { ExecutionService } from './execution.service';
import { RunsController } from './runs.controller';

@Module({
  controllers: [RunsController],
  providers: [ExecutionService],
})
export class ExecutionModule {}
