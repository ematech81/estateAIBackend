import { z } from 'zod';
import { newPassword } from '../auth/auth.validation';

// Deliberately excludes email/password/role — changing those needs
// re-verification/uniqueness handling not built in this milestone.
export const updateProfileSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  phone: z.string().min(7).max(30).optional(),
  businessName: z.string().min(2).max(150).optional(),
  primaryLocation: z.string().min(2).max(150).optional(),
  emailMarketingOptIn: z.boolean().optional(),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(1000),
  newPassword,
});
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Enter your password to delete your account').max(1000),
});
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;

// Public agent directory — no auth, no free-text search (that's what the
// property search is for); just pagination.
export const listAgentsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(24).default(12),
  page: z.coerce.number().int().min(1).default(1),
});
export type ListAgentsInput = z.infer<typeof listAgentsSchema>;
