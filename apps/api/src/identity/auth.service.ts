import { Inject, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { AppError } from '@agenthub/domain';
import { APP_CONFIG, AppConfig } from '@agenthub/config';
import { PrismaClient } from '@agenthub/db';
import { PRISMA } from '../prisma/prisma.module';

const TOKEN_TTL_SECONDS = 12 * 60 * 60;

@Injectable()
export class AuthService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async register(input: { email: string; password: string; displayName: string }) {
    const email = input.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AppError('VALIDATION_ERROR', 'A valid email address is required');
    }
    if (input.password.length < 8) {
      throw new AppError('VALIDATION_ERROR', 'Password must be at least 8 characters');
    }
    if (!input.displayName.trim()) {
      throw new AppError('VALIDATION_ERROR', 'display_name is required');
    }
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new AppError('CONFLICT', 'Email already registered');
    const count = await this.prisma.user.count();
    // MVP 单人运营（设计文档 §5.1）：首个注册用户即平台管理员
    const role = count === 0 ? 'ADMIN' : 'USER';
    const passwordHash = await bcrypt.hash(input.password, 10);
    const user = await this.prisma.user.create({
      data: { email, passwordHash, displayName: input.displayName.trim(), role },
    });
    return { id: user.id, email: user.email, display_name: user.displayName, role: user.role };
  }

  async login(input: { email: string; password: string }) {
    const email = input.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    const ok = user ? await bcrypt.compare(input.password, user.passwordHash) : false;
    if (!user || user.status !== 'ACTIVE' || !ok) {
      throw new AppError('UNAUTHENTICATED', 'Invalid email or password');
    }
    const token = jwt.sign({ sub: user.id, role: user.role }, this.config.JWT_SECRET, {
      expiresIn: TOKEN_TTL_SECONDS,
    });
    return { access_token: token, token_type: 'Bearer', expires_in: TOKEN_TTL_SECONDS };
  }

  async verifyToken(token: string): Promise<{ sub: string; role: string }> {
    try {
      return jwt.verify(token, this.config.JWT_SECRET) as { sub: string; role: string };
    } catch {
      throw new AppError('UNAUTHENTICATED', 'Invalid or expired token');
    }
  }
}
