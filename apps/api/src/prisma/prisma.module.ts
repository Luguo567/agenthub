import { Global, Module } from '@nestjs/common';
import { getPrisma } from '@agenthub/db';

export const PRISMA = 'PRISMA';

@Global()
@Module({
  providers: [{ provide: PRISMA, useFactory: () => getPrisma() }],
  exports: [PRISMA],
})
export class PrismaModule {}
