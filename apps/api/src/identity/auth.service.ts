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

  async register(input: {
    email: string;
    password: string;
    displayName: string;
    accountType?: 'user' | 'creator';
  }) {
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
    const passwordHash = await bcrypt.hash(input.password, 10);
    const role = input.accountType === 'creator' ? 'CREATOR' : 'USER';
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

  /**
   * Verify the signature first, then reload the account from the database.
   * Roles and suspension state are mutable administrative data; trusting the
   * copy embedded in a long-lived JWT would let a suspended account continue
   * using protected endpoints until token expiry.
   */
  async verifyToken(token: string): Promise<{ sub: string; role: string }> {
    let payload: { sub?: unknown };
    try {
      payload = jwt.verify(token, this.config.JWT_SECRET) as { sub?: unknown };
    } catch {
      throw new AppError('UNAUTHENTICATED', 'Invalid or expired token');
    }
    if (typeof payload.sub !== 'string' || !payload.sub) {
      throw new AppError('UNAUTHENTICATED', 'Invalid or expired token');
    }
    // Database failures are intentionally allowed to propagate as server
    // errors instead of being mislabeled as a client authentication failure.
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, role: true, status: true },
    });
    if (!user || user.status !== 'ACTIVE') {
      throw new AppError('UNAUTHENTICATED', 'Invalid or expired token');
    }
    return { sub: user.id, role: user.role };
  }
}
