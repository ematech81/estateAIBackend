import { z } from 'zod';

// bcrypt only reads the first 72 bytes, so anything longer would be silently
// ignored. Counted in bytes, as bcrypt does. Applied when a password is set,
// not at login, so nobody with an older long password is locked out.
export const newPassword = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .refine((p) => Buffer.byteLength(p) <= 72, 'Password must be at most 72 characters');

export const registerSchema = z.object({
  email: z.string().email().max(254),
  password: newPassword,
  name: z.string().min(2).max(100),
  role: z.enum(['agent', 'agency', 'owner']), // admin accounts are not self-registrable
  phone: z.string().min(7).max(30).optional(),
  businessName: z.string().min(2).max(150).optional(),
  primaryLocation: z.string().min(2).max(150).optional(),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1),
  // "Remember me for 30 days": issues a longer-lived token.
  rememberMe: z.boolean().optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const forgotPasswordSchema = z.object({
  email: z.string().email().max(254),
});
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z.object({
  token: z.string().min(1).max(200),
  newPassword,
});
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const verifyEmailSchema = z.object({
  // Typed by hand, so spaces/dashes/lowercase are tolerated — normalised server-side.
  code: z.string().trim().min(4).max(20),
});
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;
