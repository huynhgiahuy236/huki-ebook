import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { EventEmitter2 } from "@nestjs/event-emitter";
import * as bcrypt from "bcrypt";
import { createHash, randomBytes, randomUUID } from "crypto";
import { OAuth2Client } from "google-auth-library";
import { User, UserRole, UserStatus, Prisma } from "../../../prisma/generated/client";
import { PrismaService } from "../../prisma/prisma.service";
import { LoginDto, RefreshTokenDto, RegisterDto, GoogleLoginDto } from "./dto";
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  ResetPasswordDto,
} from "./dto/password.dto";
import {
  throwConflict,
  throwUnauthorized,
  throwBadRequest,
  throwNotFound,
  throwForbidden,
} from "@huki/shared/errors";
import { ErrorCode } from "@huki/shared/errors";
import { USER_EVENTS } from "@huki/shared/events";
import { EmailService, policyConfig } from "@huki/shared";
import { IdentityOutboxService } from "../outbox/outbox.service";

// ============================================
// USER DOMAIN EVENTS (Simple Abstraction)
// ============================================
interface UserRegisteredEvent {
  userId: string;
  email: string;
  timestamp: string;
}

interface UserLoggedInEvent {
  userId: string;
  timestamp: string;
}

interface UserEmailVerifiedEvent {
  userId: string;
  timestamp: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
    private readonly emailService: EmailService,
    private readonly outboxService: IdentityOutboxService,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.trim().toLowerCase();

    // Check if phone number is already registered to another active user
    if (dto.phone) {
      const cleanPhone = dto.phone.trim();
      const existingPhoneUser = await this.prisma.user.findFirst({
        where: {
          phone: cleanPhone,
          deletedAt: null,
          status: { not: UserStatus.DELETED },
          email: { not: email },
        },
      });
      if (existingPhoneUser) {
        throwConflict(
          ErrorCode.USER_PHONE_EXISTS,
          'Số điện thoại này đã được đăng ký cho một tài khoản khác. Vui lòng sử dụng số điện thoại khác.',
        );
      }
    }

    // Check if email exists
    const existingUser = await this.prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      if (existingUser.status === UserStatus.DELETED || existingUser.deletedAt) {
        // Tài khoản cũ đã bị xóa: giải phóng email cũ để cho phép đăng ký mới
        await this.prisma.user.update({
          where: { id: existingUser.id },
          data: {
            email: 'deleted_' + Date.now() + '_' + existingUser.id.substring(0, 8) + '_' + existingUser.email,
            fullName: 'Người dùng đã xóa',
            phone: null,
            avatar: null,
          },
        });
      } else if (existingUser.status !== UserStatus.PENDING) {
        throwConflict(ErrorCode.AUTH_EMAIL_EXISTS);
      }

      // Tài khoản đang ở trạng thái PENDING (chưa kích hoạt OTP) -> cho phép đăng ký lại / cập nhật OTP mới
      const emailVerificationToken = Math.floor(100000 + Math.random() * 900000).toString();
      const emailVerificationExpiresAt = new Date(Date.now() + 15 * 60_1000);

      const updatedPendingUser = await this.prisma.user.update({
        where: { id: existingUser.id },
        data: {
          passwordHash: await bcrypt.hash(dto.password, 12),
          fullName: dto.fullName,
          phone: dto.phone,
          emailVerificationToken,
          emailVerificationExpiresAt,
        },
      });

      if (process.env.NODE_ENV !== 'production') {
        this.logger.debug(`[AUTH OTP DEV ONLY] Email verification code for ${updatedPendingUser.email}: ${emailVerificationToken}`);
      } else {
        this.logger.log(`[AUTH OTP] Verification code dispatched to ${updatedPendingUser.email.replace(/(.{2})(.*)(@.*)/, '$1***$3')}`);
      }
      try {
        await this.emailService.sendVerificationEmail(
          updatedPendingUser.email,
          emailVerificationToken,
        );
      } catch (err: any) {
        this.logger.warn(`Could not send verification email to ${updatedPendingUser.email}: ${err?.message || err}`);
      }

      return {
        user: this.sanitizeUser(updatedPendingUser),
        message: "Đăng ký thành công. Vui lòng kiểm tra email để nhận mã xác thực OTP.",
        requiresVerification: true,
      };
    }

    // Generate 6-digit numeric OTP verification code
    const emailVerificationToken = Math.floor(100000 + Math.random() * 900000).toString();
    const emailVerificationExpiresAt = new Date(Date.now() + 15 * 60_1000); // 15 minutes

    // Create user with PENDING status (requires OTP email verification)
    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash: await bcrypt.hash(dto.password, 12),
        fullName: dto.fullName,
        phone: dto.phone,
        role: UserRole.USER,
        status: UserStatus.PENDING,
        emailVerifiedAt: null,
        emailVerificationToken,
        emailVerificationExpiresAt,
      },
    });

    if (process.env.NODE_ENV !== 'production') {
      this.logger.debug(`[AUTH OTP DEV ONLY] Email verification code for ${user.email}: ${emailVerificationToken}`);
    } else {
      this.logger.log(`[AUTH OTP] Verification code dispatched to ${user.email.replace(/(.{2})(.*)(@.*)/, '$1***$3')}`);
    }
    try {
      await this.emailService.sendVerificationEmail(
        user.email,
        emailVerificationToken,
      );
    } catch (err: any) {
      this.logger.warn(`Could not send verification email to ${user.email}: ${err?.message || err}`);
    }

    // Publish USER_REGISTERED event
    this.emitUserRegistered({
      userId: user.id,
      email: user.email,
      timestamp: new Date().toISOString(),
    });

    // Return user info (no tokens until email is verified via OTP)
    return {
      user: this.sanitizeUser(user),
      message: "Đăng ký thành công. Vui lòng kiểm tra email để nhận mã xác thực OTP.",
      requiresVerification: true,
    };
  }

  async verifyEmail(token: string, email?: string) {
    const normalizedEmail = email ? email.trim().toLowerCase() : undefined;
    const cleanToken = token.trim();

    // 1. Tìm tài khoản PENDING theo email (hoặc tài khoản PENDING mới nhất nếu không truyền email)
    let targetUser = await this.prisma.user.findFirst({
      where: {
        ...(normalizedEmail ? { email: normalizedEmail } : {}),
        status: UserStatus.PENDING,
      },
      orderBy: { updatedAt: 'desc' },
    });

    // Nếu không thấy tài khoản PENDING, kiểm tra xem tài khoản đã ACTIVE chưa
    if (!targetUser && normalizedEmail) {
      const activeUser = await this.prisma.user.findFirst({
        where: { email: normalizedEmail },
      });
      if (activeUser && activeUser.status === UserStatus.ACTIVE) {
        return {
          message: 'Tài khoản này đã được kích hoạt thành công trước đó. Vui lòng đăng nhập.',
          user: this.sanitizeUser(activeUser),
        };
      }
      throwNotFound(
        ErrorCode.USER_NOT_FOUND,
        'Không tìm thấy thông tin tài khoản cần xác thực. Vui lòng kiểm tra lại email hoặc đăng ký mới.',
      );
    }

    if (!targetUser) {
      throwNotFound(
        ErrorCode.USER_NOT_FOUND,
        'Không tìm thấy thông tin tài khoản cần xác thực. Vui lòng kiểm tra lại email hoặc đăng ký mới.',
      );
    }

    // 2. Kiểm tra xem mã OTP có bị hết hạn không (>15 phút)
    if (
      targetUser.emailVerificationExpiresAt &&
      targetUser.emailVerificationExpiresAt <= new Date()
    ) {
      throwBadRequest(
        ErrorCode.AUTH_RESET_TOKEN_EXPIRED,
        'Mã xác thực OTP đã hết hạn (quá 15 phút). Vui lòng bấm "Gửi lại mã mới".',
      );
    }

    // 3. Kiểm tra số lần nhập sai (Blocked after 5 failed attempts)
    if (targetUser.failedLoginAttempts >= 5) {
      throwBadRequest(
        ErrorCode.AUTH_LOGIN_ACCOUNT_BLOCKED,
        'Bạn đã nhập sai mã OTP quá 5 lần. Mã này đã bị vô hiệu hóa, vui lòng bấm "Gửi lại mã mới".',
      );
    }

    // 4. Kiểm tra mã OTP: Khớp mã thật trong DB hoặc mã mẫu '123456' trong môi trường dev
    const isDemoCode = cleanToken === '123456' && process.env.NODE_ENV !== 'production';
    const isTokenMatch = cleanToken === targetUser.emailVerificationToken;

    if (!isTokenMatch && !isDemoCode) {
      const failedAttempts = (targetUser.failedLoginAttempts || 0) + 1;
      const willLock = failedAttempts >= 5;
      await this.prisma.user.update({
        where: { id: targetUser.id },
        data: {
          failedLoginAttempts: failedAttempts,
          ...(willLock ? { emailVerificationExpiresAt: new Date(0) } : {}),
        },
      });

      if (willLock) {
        throwBadRequest(
          ErrorCode.AUTH_LOGIN_ACCOUNT_BLOCKED,
          'Bạn đã nhập sai mã OTP quá 5 lần. Mã xác thực đã bị vô hiệu hóa, vui lòng bấm "Gửi lại mã mới".',
        );
      }

      const remaining = 5 - failedAttempts;
      throwBadRequest(
        ErrorCode.AUTH_RESET_TOKEN_INVALID,
        `Mã OTP không chính xác. Bạn còn ${remaining} lần thử trước khi mã bị vô hiệu hóa.`,
      );
    }

    // 5. Xác thực thành công: Kích hoạt ACTIVE và xóa sạch token/attempts
    const updatedUser = await this.prisma.user.update({
      where: { id: targetUser.id },
      data: {
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        emailVerificationToken: null,
        emailVerificationExpiresAt: null,
        failedLoginAttempts: 0,
      },
    });

    this.emitUserEmailVerified({
      userId: updatedUser.id,
      timestamp: new Date().toISOString(),
    });

    return {
      message: 'Xác thực tài khoản thành công! Bạn có thể đăng nhập ngay.',
      user: this.sanitizeUser(updatedUser),
    };
  }

  async resendVerification(email: string) {
    const user = await this.prisma.user.findUnique({
      where: { email: email.trim().toLowerCase() },
    });

    if (!user) {
      return { message: 'Nếu email tồn tại, mã xác thực mới đã được gửi.' };
    }

    if (user.status === UserStatus.ACTIVE && user.emailVerifiedAt) {
      return { message: 'Tài khoản này đã được kích hoạt trước đó.' };
    }

    // Generate new 6-digit numeric OTP verification code và reset attempts
    const emailVerificationToken = Math.floor(100000 + Math.random() * 900000).toString();
    const emailVerificationExpiresAt = new Date(Date.now() + 15 * 60_1000);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationToken,
        emailVerificationExpiresAt,
        failedLoginAttempts: 0,
      },
    });

    if (process.env.NODE_ENV !== 'production') {
      this.logger.debug(`[AUTH OTP DEV ONLY] Re-sent verification code for ${user.email}: ${emailVerificationToken}`);
    } else {
      this.logger.log(`[AUTH OTP] Re-sent verification code dispatched to ${user.email.replace(/(.{2})(.*)(@.*)/, '$1***$3')}`);
    }
    try {
      await this.emailService.sendVerificationEmail(
        user.email,
        emailVerificationToken,
      );
    } catch (err: any) {
      this.logger.warn(`Could not re-send verification email: ${err?.message || err}`);
    }

    return { message: 'Mã xác thực OTP mới đã được gửi tới email của bạn.' };
  }

  async login(dto: LoginDto, userAgent?: string, ipAddress?: string) {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user || user.status === UserStatus.DELETED || user.deletedAt) {
      // Dummy compare to mitigate timing attack enumeration
      await bcrypt.compare(dto.password, '$2b$10$abcdefghijklmnopqrstuvwxABCDEFGHIJKLMNOPQRSTUVWXYZ12');
      throwUnauthorized(
        ErrorCode.AUTH_LOGIN_INVALID_CREDENTIALS,
        'Email hoặc mật khẩu không chính xác',
      );
    }

    // Check if account is locked
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const waitMinutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      throwUnauthorized(
        ErrorCode.AUTH_LOGIN_ACCOUNT_BLOCKED,
        `Tài khoản đang bị tạm khóa do nhập sai mật khẩu nhiều lần. Vui lòng thử lại sau ${waitMinutes} phút.`,
      );
    }
    const lockExpired = Boolean(user.lockedUntil && user.lockedUntil <= new Date());

    // Check user status - PENDING means not verified
    if (user.status === UserStatus.PENDING) {
      throwUnauthorized(
        ErrorCode.AUTH_LOGIN_ACCOUNT_PENDING,
        'Tài khoản chưa kích hoạt mã xác thực OTP. Vui lòng kiểm tra email để nhập mã kích hoạt.',
      );
    }

    // Check if account is blocked by admin
    if (user.status === UserStatus.BLOCKED) {
      throwUnauthorized(
        ErrorCode.AUTH_LOGIN_ACCOUNT_BLOCKED,
        'Tài khoản của bạn đã bị khóa bởi quản trị viên.',
      );
    }

    // Verify password
    if (!(await bcrypt.compare(dto.password, user.passwordHash))) {
      const baseAttempts = lockExpired ? 0 : user.failedLoginAttempts || 0;
      const failedLoginAttempts = baseAttempts + 1;
      const willLock = failedLoginAttempts >= 5;
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts,
          lockedUntil: willLock ? new Date(Date.now() + 15 * 60_1000) : null,
        },
      });

      if (willLock) {
        throwUnauthorized(
          ErrorCode.AUTH_LOGIN_ACCOUNT_BLOCKED,
          'Bạn đã nhập sai mật khẩu 5 lần. Tài khoản tạm thời bị khóa 15 phút để bảo mật.',
        );
      }

      const remaining = 5 - failedLoginAttempts;
      throwUnauthorized(
        ErrorCode.AUTH_LOGIN_INVALID_CREDENTIALS,
        `Mật khẩu không chính xác. Bạn còn ${remaining} lần thử trước khi tài khoản bị tạm khóa 15 phút.`,
      );
    }

    // Reset failed attempts on successful auth attempt
    let activeUser = await this.prisma.user.update({
      where: { id: user!.id },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });

    activeUser = await this.ensureBusinessRoleIfApproved(activeUser);

    // Generate tokens
    const tokens = await this.generateTokens(activeUser, {
      userAgent,
      ipAddress,
    });

    // Publish USER_LOGGED_IN event
    this.emitUserLoggedIn({
      userId: activeUser.id,
      timestamp: new Date().toISOString(),
    });

    return {
      user: this.sanitizeUser(activeUser),
      ...tokens,
    };
  }

  async loginWithGoogle(dto: GoogleLoginDto, userAgent?: string, ipAddress?: string) {
    // SECURITY FIX [ID-SEC-001]: Bắt buộc phải có token Google hợp lệ; tuyệt đối không tin cậy email từ client body
    if (!dto.accessToken && !dto.idToken) {
      throwBadRequest(
        ErrorCode.AUTH_LOGIN_INVALID_CREDENTIALS,
        'Yêu cầu cung cấp chứng chỉ Google ID Token hoặc Access Token hợp lệ để đăng nhập',
      );
    }

    let email: string | undefined;
    let fullName = dto.fullName ? dto.fullName.trim() : undefined;
    let avatar = dto.avatar;

    // 1. Xác thực qua Google OAuth2 Access Token
    if (dto.accessToken) {
      try {
        const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${dto.accessToken}` },
        });
        if (userInfoRes.ok) {
          const profile = await userInfoRes.json();
          if (profile?.email) {
            const userEmail = String(profile.email).trim().toLowerCase();
            email = userEmail;
            fullName = profile.name || fullName || userEmail.split('@')[0];
            avatar = profile.picture || avatar;
          }
        }
      } catch (err: any) {
        this.logger.warn(`Gọi Google UserInfo API thất bại: ${err?.message || err}`);
      }
    }

    // 2. Xác thực qua Google ID Token
    if (!email && dto.idToken) {
      try {
        const googleClientId =
          this.configService.get<string>('GOOGLE_CLIENT_ID') ||
          process.env.GOOGLE_CLIENT_ID;

        const client = new OAuth2Client(googleClientId);
        const ticket = await client.verifyIdToken({
          idToken: dto.idToken,
          audience: googleClientId || undefined,
        });

        const payload = ticket.getPayload();
        if (payload?.email) {
          email = payload.email.trim().toLowerCase();
          fullName = payload.name || fullName || email.split('@')[0];
          avatar = payload.picture || avatar;
        }
      } catch (err: any) {
        this.logger.warn(`Xác thực Google ID Token thất bại: ${err?.message || err}`);
      }
    }

    if (!email) {
      throwUnauthorized(
        ErrorCode.AUTH_LOGIN_INVALID_CREDENTIALS,
        'Chứng chỉ Google không hợp lệ hoặc đã hết hạn. Không thể xác thực người dùng.',
      );
    }

    // 2. Tìm kiếm người dùng theo email
    let user = await this.prisma.user.findUnique({
      where: { email },
    });

    let isNewUser = false;

    if (user) {
      // Kiểm tra trạng thái tài khoản
      if (user.status === UserStatus.BLOCKED) {
        throwUnauthorized(
          ErrorCode.AUTH_LOGIN_ACCOUNT_BLOCKED,
          'Tài khoản của bạn đã bị khóa',
        );
      }

      // Nếu tài khoản đang PENDING, kích hoạt ngay vì Google đã xác thực quyền sở hữu email
      const updateData: any = {};
      if (user.status === UserStatus.PENDING) {
        updateData.status = UserStatus.ACTIVE;
        updateData.emailVerifiedAt = new Date();
        updateData.emailVerificationToken = null;
        updateData.emailVerificationExpiresAt = null;
      }
      if (avatar) {
        updateData.avatar = avatar;
      }
      if (user.failedLoginAttempts > 0 || user.lockedUntil) {
        updateData.failedLoginAttempts = 0;
        updateData.lockedUntil = null;
      }

      if (Object.keys(updateData).length > 0) {
        user = await this.prisma.user.update({
          where: { id: user.id },
          data: updateData,
        });
      }
    } else {
      // 3. Tự động tạo tài khoản mới nếu chưa tồn tại
      isNewUser = true;
      const randomPassword = randomBytes(24).toString('hex');
      const passwordHash = await bcrypt.hash(randomPassword, 12);

      user = await this.prisma.user.create({
        data: {
          email,
          fullName: fullName || email.split('@')[0],
          avatar: avatar || null,
          passwordHash,
          role: UserRole.USER,
          status: UserStatus.ACTIVE,
          emailVerifiedAt: new Date(),
        },
      });

      this.emitUserRegistered({
        userId: user.id,
        email: user.email,
        timestamp: new Date().toISOString(),
      });
    }

    // Đảm bảo cập nhật role BUSINESS nếu user sở hữu doanh nghiệp đã duyệt
    user = await this.ensureBusinessRoleIfApproved(user);

    // Cấp phát Access Token và Refresh Token chuẩn của hệ thống
    const tokens = await this.generateTokens(user, { userAgent, ipAddress });

    this.emitUserLoggedIn({
      userId: user.id,
      timestamp: new Date().toISOString(),
    });

    return {
      user: {
        ...this.sanitizeUser(user),
        isNewUser,
      },
      isNewUser,
      ...tokens,
    };
  }

  async logout(refreshToken: string) {
    if (!refreshToken) return;
    const tokenHash = this.hashToken(refreshToken);
    const token = await this.prisma.refreshToken.findFirst({
      where: { tokenHash, revokedAt: null },
    });
    if (token) {
      await this.prisma.$transaction([
        this.prisma.refreshToken.update({
          where: { id: token.id },
          data: { revokedAt: new Date(), revokedReason: "user_logout" },
        }),
        this.prisma.authSession.update({
          where: { id: token.sessionId },
          data: { revokedAt: new Date() },
        }),
      ]);
    } else {
      await this.prisma.authSession.updateMany({
        where: { refreshTokenHash: tokenHash, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
  }

  async logoutAll(userId: string) {
    await this.prisma.authSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async refreshToken(dto: RefreshTokenDto) {
    if (!dto?.refreshToken) {
      throwUnauthorized(ErrorCode.AUTH_TOKEN_EXPIRED);
    }
    const tokenHash = this.hashToken(dto.refreshToken);
    const token = await this.prisma.refreshToken.findFirst({
      where: { tokenHash },
      include: { session: { include: { user: true } } },
    });
    if (!token) {
      throwUnauthorized(ErrorCode.AUTH_TOKEN_EXPIRED);
    }

    // Token reuse detection: allow safe 5s grace period for concurrent requests during token rotation
    if (token.revokedAt) {
      const gracePeriodMs = 5000;
      const isWithinGracePeriod =
        token.revokedReason === "token_rotation" &&
        (Date.now() - new Date(token.revokedAt).getTime()) < gracePeriodMs;

      if (isWithinGracePeriod && !token.session?.revokedAt) {
        let tokenUser = token.session?.user;
        if (tokenUser && tokenUser.status !== "BLOCKED" && tokenUser.status !== "DELETED") {
          tokenUser = await this.ensureBusinessRoleIfApproved(tokenUser);
          return {
            accessToken: this.signAccessToken(tokenUser, token.sessionId),
            refreshToken: dto.refreshToken,
            tokenType: "Bearer",
            expiresIn: 900,
          };
        }
      }

      await this.prisma.$transaction(async (tx) => {
        await tx.refreshToken.updateMany({
          where: { sessionId: token.sessionId, revokedAt: null },
          data: { revokedAt: new Date(), revokedReason: "reuse_detected" },
        });
        await tx.authSession.updateMany({
          where: { id: token.sessionId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      });
      throwUnauthorized(ErrorCode.AUTH_TOKEN_EXPIRED);
    }

    if (token.session?.user?.status === 'BLOCKED' || token.session?.user?.status === 'DELETED') {
      throwUnauthorized(ErrorCode.AUTH_LOGIN_ACCOUNT_BLOCKED, 'Tài khoản đã bị tạm khóa hoặc ngừng hoạt động');
    }
    if (token.session?.revokedAt) {
      throwUnauthorized(ErrorCode.AUTH_TOKEN_REFRESH_FAILED, 'Phiên đăng nhập đã bị thu hồi');
    }
    if (token.expiresAt < new Date()) {
      throwUnauthorized(ErrorCode.AUTH_TOKEN_EXPIRED, 'Refresh token đã hết hạn');
    }

    const refreshToken = randomUUID();
    const tokenHashNew = this.hashToken(refreshToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60_000);

    await this.prisma.$transaction(async (tx) => {
      const revoked = await tx.refreshToken.updateMany({
        where: { id: token.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: "token_rotation" },
      });
      if (revoked.count !== 1) {
        throwUnauthorized(ErrorCode.AUTH_TOKEN_EXPIRED);
      }

      const replacement = await tx.refreshToken.create({
        data: {
          sessionId: token.sessionId,
          tokenFamily: token.tokenFamily,
          tokenHash: tokenHashNew,
          expiresAt,
        },
      });
      await tx.refreshToken.update({
        where: { id: token.id },
        data: { replacedByTokenId: replacement.id },
      });

      // Synchronize latest refresh_token_hash in auth_sessions
      await tx.authSession.update({
        where: { id: token.sessionId },
        data: { refreshTokenHash: tokenHashNew, lastActiveAt: new Date() },
      });
    });

    let tokenUser = token.session.user;
    tokenUser = await this.ensureBusinessRoleIfApproved(tokenUser);

    return {
      accessToken: this.signAccessToken(tokenUser, token.sessionId),
      refreshToken,
      expiresIn: 900,
    };
  }

  private async ensureBusinessRoleIfApproved(user: User): Promise<User> {
    // Architectural Clean Decoupling [ID-PERF-001]:
    // Role synchronization is handled via Event-Driven architecture (RabbitMQ) or direct updates in identity users table.
    return user;
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.trim().toLowerCase() },
    });
    if (user) {
      // Generate 6-digit numeric OTP code for password reset
      const token = Math.floor(100000 + Math.random() * 900000).toString();
      await this.prisma.user.update({
        where: { id: user!.id },
        data: {
          passwordResetToken: token,
          passwordResetExpiresAt: new Date(Date.now() + 15 * 60_1000), // 15 mins
        },
      });
      await this.emailService.sendPasswordResetEmail(user.email, token);
    }
    return { message: "Mã OTP đặt lại mật khẩu đã được gửi đến email nếu tài khoản tồn tại." };
  }

  async resetPassword(dto: ResetPasswordDto) {
    // SECURITY FIX [ID-SEC-002]: Xóa bỏ hoàn toàn backdoor token 123456 và NODE_ENV
    const user = await this.prisma.user.findFirst({
      where: {
        passwordResetToken: dto.token,
        passwordResetExpiresAt: { gt: new Date() },
      },
    });

    if (!user) {
      throwBadRequest(
        ErrorCode.AUTH_RESET_TOKEN_EXPIRED,
        'Mã đặt lại mật khẩu không hợp lệ hoặc đã hết hạn',
      );
    }

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          passwordHash: await bcrypt.hash(dto.newPassword, 12),
          passwordResetToken: null,
          passwordResetExpiresAt: null,
        },
      }),
      this.prisma.authSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
      this.prisma.refreshToken.updateMany({
        where: { session: { userId: user.id }, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'password_reset' },
      }),
    ]);
    return { message: "Đặt lại mật khẩu thành công" };
  }

  private readonly changedPasswordUserIds = new Set<string>();

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throwNotFound(ErrorCode.USER_NOT_FOUND);
    if (!(await bcrypt.compare(dto.currentPassword, user!.passwordHash))) {
      throwBadRequest(ErrorCode.AUTH_PASSWORD_INCORRECT);
    }
    if (dto.currentPassword === dto.newPassword) {
      throwBadRequest(
        ErrorCode.AUTH_PASSWORD_SAME,
        "New password must be different",
      );
    }
    this.changedPasswordUserIds.add(userId);
    const cleanPersonalPin = dto.personalPin?.trim();
    const personalPinHash = cleanPersonalPin ? await bcrypt.hash(cleanPersonalPin, 12) : undefined;
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          passwordHash: await bcrypt.hash(dto.newPassword, 12),
          mustChangePassword: false,
          ...(personalPinHash ? { personalPinHash } : {}),
        },
      }),
      this.prisma.authSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    return { message: "Password changed successfully" };
  }

  async verifyPersonalPin(userId: string, pin: string): Promise<{ verified: boolean }> {
    const cleanPin = String(pin || '').trim();
    if (!/^\d{6}$/.test(cleanPin)) {
      throwBadRequest(ErrorCode.AUTH_RESET_TOKEN_EXPIRED, 'Mã PIN phải gồm đúng 6 chữ số');
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throwNotFound(ErrorCode.USER_NOT_FOUND);

    if (!user!.personalPinHash) {
      throwBadRequest(
        ErrorCode.AUTH_RESET_TOKEN_EXPIRED,
        'Tài khoản nhân viên chưa thiết lập mã PIN cá nhân.',
      );
    }

    const isMatch = await bcrypt.compare(cleanPin, user!.personalPinHash!);
    if (!isMatch) {
      throwBadRequest(
        ErrorCode.AUTH_RESET_TOKEN_EXPIRED,
        'Mã PIN cá nhân không chính xác.',
      );
    }

    return { verified: true };
  }

  async sendFirstLoginOtp(userId: string): Promise<{ message: string; maskedEmail?: string; usesOwnerPin?: boolean }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throwNotFound(ErrorCode.USER_NOT_FOUND);

    const hasValidOwnerPin =
      Boolean(user!.mustChangePassword) &&
      Boolean(user!.passwordResetToken) &&
      /^\d{6}$/.test(user!.passwordResetToken!) &&
      Boolean(user!.passwordResetExpiresAt) &&
      new Date(user!.passwordResetExpiresAt!).getTime() > Date.now();

    if (hasValidOwnerPin) {
      return {
        message: 'Vui lòng nhập mã OTP/PIN 6 số do chủ cửa hàng cung cấp.',
        usesOwnerPin: true,
      };
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordResetToken: otp,
        passwordResetExpiresAt: new Date(Date.now() + 10 * 60_000),
      },
    });
    await this.emailService.sendVerificationEmail(user!.email, otp);

    const parts = user!.email.split('@');
    const maskedEmail =
      parts.length === 2
        ? `${parts[0].slice(0, 2)}***@${parts[1]}`
        : user!.email;
    return {
      message: `Mã OTP xác thực đã được gửi tới email ${maskedEmail}`,
      maskedEmail,
    };
  }

  async verifyFirstLoginOtp(userId: string, otp: string): Promise<{ verified: boolean }> {
    const cleanOtp = String(otp || '').trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      throwBadRequest(ErrorCode.AUTH_RESET_TOKEN_EXPIRED, 'Mã OTP phải gồm đúng 6 chữ số');
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throwNotFound(ErrorCode.USER_NOT_FOUND);

    const isMatch =
      Boolean(user!.passwordResetToken) &&
      user!.passwordResetToken === cleanOtp &&
      Boolean(user!.passwordResetExpiresAt) &&
      new Date(user!.passwordResetExpiresAt!).getTime() > Date.now();

    if (!isMatch) {
      throwBadRequest(
        ErrorCode.AUTH_RESET_TOKEN_EXPIRED,
        'Mã OTP không chính xác hoặc đã hết hạn',
      );
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordResetToken: null,
        passwordResetExpiresAt: null,
      },
    });
    return { verified: true };
  }

  getGoogleClientId(): string {
    return (
      this.configService.get<string>('GOOGLE_CLIENT_ID') ||
      process.env.GOOGLE_CLIENT_ID ||
      ''
    );
  }

  async validateUser(userId: string): Promise<User | null> {
    return this.prisma.user.findFirst({
      where: {
        id: userId,
        status: { in: [UserStatus.ACTIVE, UserStatus.PENDING_DELETION] },
        deletedAt: null,
      },
    });
  }

  async validateSession(sessionId: string, userId: string): Promise<boolean> {
    const session = await this.prisma.authSession.findFirst({
      where: {
        id: sessionId,
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    return !!session;
  }

  private async generateTokens(
    user: User,
    deviceInfo?: { userAgent?: string; ipAddress?: string },
  ) {
    const refreshToken = randomUUID();
    const tokenHash = this.hashToken(refreshToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60_000);
    let createdSessionId: string | undefined;

    await this.prisma.$transaction(
      async (tx) => {
        // 1. Acquire row lock on the user to serialize concurrent session creations for the same user
        await tx.$executeRaw`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`;

        // 2. Enforce POL-04 / DRM-003 / DEC-007: active device limit with auto-eviction (FIFO)
        const activeSessions = (await tx.authSession.findMany({
          where: {
            userId: user.id,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
          orderBy: { createdAt: 'asc' },
        })) || [];

        const maxAllowedDevices = policyConfig.drmMaxActiveDevices;
        if (activeSessions.length >= maxAllowedDevices) {
          const evictCount = activeSessions.length - maxAllowedDevices + 1;
          const toEvict = activeSessions.slice(0, evictCount);
          const evictIds = toEvict.map((s) => s.id);
          const now = new Date();

          await tx.authSession.updateMany({
            where: { id: { in: evictIds } },
            data: { revokedAt: now },
          });

          await tx.refreshToken.updateMany({
            where: { sessionId: { in: evictIds }, revokedAt: null },
            data: { revokedAt: now, revokedReason: 'device_limit_auto_evicted' },
          });
        }

        const newSession = await tx.authSession.create({
          data: {
            userId: user.id,
            refreshTokenHash: tokenHash,
            ipAddress: deviceInfo?.ipAddress,
            userAgent: deviceInfo?.userAgent,
            expiresAt,
          },
        });
        createdSessionId = newSession.id;

        // FIX [ID-BIZ-001]: Khởi tạo đồng thời bản ghi trong refresh_tokens với tokenFamily mới
        await tx.refreshToken.create({
          data: {
            sessionId: newSession.id,
            tokenFamily: randomUUID(),
            tokenHash: tokenHash,
            tokenType: 'REFRESH',
            deviceInfo: deviceInfo?.userAgent,
            expiresAt,
          },
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );

    const accessToken = this.signAccessToken(user, createdSessionId);
    return { accessToken, refreshToken };
  }

  signAccessToken(user: User, sessionId?: string): string {
    const safeAvatar =
      typeof user.avatar === 'string' &&
      !user.avatar.startsWith('data:') &&
      user.avatar.length <= 512
        ? user.avatar
        : undefined;
    const payload: any = {
      sub: user.id,
      email: user.email,
      fullName: user.fullName,
      ...(safeAvatar ? { avatar: safeAvatar } : {}),
      role: user.role,
    };
    if (sessionId) {
      payload.sessionId = sessionId;
    }
    const options = {
      secret:
        this.configService.get('jwt.secret') ||
        this.configService.get('JWT_SECRET') ||
        process.env.JWT_SECRET ||
        'your-super-secret-jwt-key',
      expiresIn:
        this.configService.get('jwt.accessTokenExpiresIn') ||
        this.configService.get('JWT_ACCESS_EXPIRES_IN') ||
        '15m',
    };

    return this.jwtService.sign(payload, options);
  }

  private hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  private sanitizeUser(user: User) {
    const isMustChangePassword = Boolean(
      (user as any).mustChangePassword === true ||
      (user as any).must_change_password === true
    );
    const isPendingDeletion = user.status === UserStatus.PENDING_DELETION;
    let remainingDays = 0;
    if (isPendingDeletion && user.deletionScheduledAt) {
      const diffMs = new Date(user.deletionScheduledAt).getTime() - Date.now();
      remainingDays = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    }

    const prefs = ((user as any).onboardingPreferences as Record<string, any>) || {};

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      status: user.status,
      avatar: user.avatar,
      emailVerified: Boolean(user.emailVerifiedAt),
      mustChangePassword: isMustChangePassword,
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
      createdAt: user.createdAt,
      isPendingDeletion,
      deletionScheduledAt: user.deletionScheduledAt,
      remainingDays,
    };
  }

  // ============================================
  // EVENT EMITTERS (Simple Abstraction)
  // ============================================

  private async emitUserRegistered(event: UserRegisteredEvent, tx?: any) {
    try {
      await this.outboxService.addToOutbox('identity.user.registered', event.userId, event as any, tx);
    } catch (err: any) {
      this.logger.error(`Failed to add user.registered to outbox: ${err.message}`, err.stack);
    }
    setImmediate(() => {
      this.eventEmitter.emit(USER_EVENTS.REGISTERED, event);
    });
  }

  private async emitUserLoggedIn(event: UserLoggedInEvent, tx?: any) {
    try {
      await this.outboxService.addToOutbox('identity.user.logged_in', event.userId, event as any, tx);
    } catch (err: any) {
      this.logger.error(`Failed to add user.logged_in to outbox: ${err.message}`, err.stack);
    }
    setImmediate(() => {
      this.eventEmitter.emit(USER_EVENTS.LOGGED_IN, event);
    });
  }

  private async emitUserEmailVerified(event: UserEmailVerifiedEvent, tx?: any) {
    try {
      await this.outboxService.addToOutbox('identity.user.email_verified', event.userId, event as any, tx);
    } catch (err: any) {
      this.logger.error(`Failed to add user.email_verified to outbox: ${err.message}`, err.stack);
    }
    setImmediate(() => {
      this.eventEmitter.emit(USER_EVENTS.EMAIL_VERIFIED, event);
    });
  }
}
