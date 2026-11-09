import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ConfigModule } from './config/config.module';
import { PrismaModule } from './prisma/prisma.module';
import { AuditModule } from './audit/audit.module';
import { ProviderModule } from './provider/provider.module';
import { IdentityModule } from './identity/identity.module';
import { CatalogModule } from './catalog/catalog.module';
import { SearchModule } from './search/search.module';
import { ExecutionModule } from './execution/execution.module';
import { MetaController } from './meta/meta.controller';
import { GlobalExceptionFilter } from './common/global-exception.filter';
import { JwtGuard } from './identity/jwt.guard';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    AuditModule,
    ProviderModule,
    IdentityModule,
    CatalogModule,
    SearchModule,
    ExecutionModule,
  ],
  controllers: [MetaController],
  providers: [
    { provide: APP_GUARD, useClass: JwtGuard },
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
  ],
})
export class AppModule {}
