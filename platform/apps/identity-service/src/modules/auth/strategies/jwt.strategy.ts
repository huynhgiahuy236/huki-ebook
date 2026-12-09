import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private configService: ConfigService,
    private authService: AuthService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey:
        configService.get('jwt.secret') ||
        configService.get('JWT_SECRET') ||
        process.env.JWT_SECRET ||
        'your-super-secret-jwt-key',
    });
  }

  async validate(payload: any) {
    const user = await this.authService.validateUser(payload.sub);

    if (!user) {
      throw new UnauthorizedException('User not found or inactive');
    }

    if (payload.sessionId) {
      const isSessionValid = await this.authService.validateSession(
        payload.sessionId,
        payload.sub,
      );
      if (!isSessionValid) {
        throw new UnauthorizedException(
          'Phiên đăng nhập đã bị thu hồi hoặc đã hết hạn.',
        );
      }
    }

    const isPendingDeletion = user.status === 'PENDING_DELETION';
    let remainingDays = 0;
    if (isPendingDeletion && user.deletionScheduledAt) {
      const diffMs = new Date(user.deletionScheduledAt).getTime() - Date.now();
      remainingDays = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    }

    const prefs = ((user as any).onboardingPreferences as Record<string, any>) || {};

    return {
      id: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      status: user.status,
      avatar: user.avatar,
      sessionId: payload.sessionId,
      hasCompletedOnboarding: Boolean((user as any).hasCompletedOnboarding),
      profile: {
        fullName: user.fullName,
        avatar: user.avatar,
        primaryGoals: prefs.primaryGoals,
        favoriteGenres: prefs.favoriteGenres,
        preferredCategories: prefs.preferredCategories,
        preferredFormats: prefs.preferredFormats,
        preferredTheme: prefs.preferredTheme,
        readingHabits: prefs.readingHabits,
        dailyMinutesGoal: prefs.dailyMinutesGoal ?? prefs.readingHabits?.dailyMinutes,
        yearlyBooksTarget: prefs.yearlyBooksTarget ?? prefs.readingHabits?.yearlyBooksTarget,
        preferredReadingTime: prefs.preferredReadingTime ?? prefs.readingHabits?.preferredTime,
      },
      isPendingDeletion,
      deletionScheduledAt: user.deletionScheduledAt,
      remainingDays,
    };
  }
}
