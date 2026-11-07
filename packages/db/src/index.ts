import { PrismaClient } from '@prisma/client';

let instance: PrismaClient | undefined;

/** 进程内单例。Worker/API 各自持有一个实例即可。 */
export function getPrisma(): PrismaClient {
  if (!instance) {
    instance = new PrismaClient();
  }
  return instance;
}

export { PrismaClient, Prisma } from '@prisma/client';
