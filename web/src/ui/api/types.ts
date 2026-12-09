export interface ApiError {
  code: string;
  message: string;
  statusCode?: number;
  details?: unknown;
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: ApiError;
  meta?: {
    page?: number;
    limit?: number;
    total?: number;
    totalPages?: number;
  };
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface BusinessMembership {
  businessId: string;
  businessName?: string;
  role: 'OWNER' | 'MEMBER';
  permissions: string[];
  status: 'ACTIVE' | 'SUSPENDED' | 'PENDING';
}

export interface UserSession {
  id: string;
  email: string;
  fullName: string;
  name?: string;
  phone?: string;
  role: 'USER' | 'BUSINESS' | 'PLATFORM_ADMIN' | string;
  status?: string;
  isPendingDeletion?: boolean;
  deletionScheduledAt?: string | null;
  remainingDays?: number | null;
  createdAt?: string;
  mustChangePassword?: boolean;
  memberships?: BusinessMembership[];
  avatarUrl?: string;
  avatar?: string | null;
  profile?: {
    fullName?: string;
    avatar?: string;
    primaryGoals?: string[];
    favoriteGenres?: string[];
    preferredCategories?: string[];
    preferredFormats?: string[];
    preferredTheme?: string;
    dailyMinutesGoal?: number;
    yearlyBooksTarget?: number;
    preferredReadingTime?: string;
    readingHabits?: {
      dailyMinutes?: number;
      yearlyBooksTarget?: number;
      preferredTime?: string;
    };
  };
  business?: {
    id: string;
    name?: string;
    slug?: string;
    ownerId?: string;
    status?: string;
    createdAt?: string;
    bankName?: string;
    bankAccountNumber?: string;
    bankAccountHolderName?: string;
    bankBranch?: string;
    currentMember?: {
      role: string;
      permissions?: string[];
    };
  };
  hasApprovedBusiness?: boolean;
  hasCompletedOnboarding?: boolean;
}

export interface LoginResponseData {
  tokens: AuthTokens;
  user: UserSession;
}
