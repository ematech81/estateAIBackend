import { Schema, model, Document, Types } from 'mongoose';
import { Property } from './Property';
import { Lead } from './Lead';
import { PropertyEvent } from './PropertyEvent';
import { SavedSearch } from './SavedSearch';
import { DeletedListing } from './DeletedListing';
import { PlanTier } from '../config/plans';
import { getEffectivePlanTier } from '../services/plans/plan.service';
import { deleteUnusedPhotos } from '../services/media/photoCleanup';

export type UserRole = 'agent' | 'agency' | 'owner' | 'admin';
export type VerificationStatus = 'unverified' | 'pending' | 'verified';

export interface IUser extends Document {
  _id: Types.ObjectId;
  email: string;
  hashedPassword: string;
  role: UserRole;
  name: string;
  phone?: string;
  businessName?: string;
  // Free-text for now (e.g. "Ikoyi, Lagos") — the agent's stated base of
  // operations, not a listing location. Useful later for per-city outreach
  // prioritization (Section 5: "inventory density per city").
  primaryLocation?: string;
  verificationStatus: VerificationStatus;
  // Confirms the agent actually owns the email they registered with —
  // deliberately separate from verificationStatus above, which is a
  // different concept (agent-identity/KYC-style verification, still
  // foundation-only with no real flow behind it). This one has a real,
  // working flow: see modules/auth's verify-email / resend-verification.
  emailVerified: boolean;
  // Login tokens carry this number; raising it signs out every older token.
  tokenVersion?: number;
  // Subscription state. planTier is "what they most recently purchased" —
  // it's never proactively reverted on expiry (no cron sweep); every
  // consumer calls plan.service.ts's getEffectivePlanTier(), which treats
  // an expired paid plan as free lazily, at read time.
  planTier: PlanTier;
  planExpiresAt?: Date;
  // Recipient-side opt-in for the "new listing" marketing email — distinct
  // from whether *this* user's own listings trigger that email to others
  // (that's automatic, gated on their plan's emailMarketingOnNewListing).
  // Defaults to false: the live Privacy Policy promises no marketing email
  // without an explicit opt-in, so this can never default to true.
  emailMarketingOptIn: boolean;
  // Set by an admin (see modules/admin). A suspended account cannot log in or
  // use an existing token, and its listings and agent profile disappear from
  // the public site. Reversible; nothing is deleted.
  suspended: boolean;
  suspendedAt?: Date;
  suspensionReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    hashedPassword: { type: String, required: true },
    role: { type: String, enum: ['agent', 'agency', 'owner', 'admin'], required: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    businessName: { type: String, trim: true },
    primaryLocation: { type: String, trim: true },
    // Foundation only for this milestone — no KYC/document verification flow yet.
    verificationStatus: {
      type: String,
      enum: ['unverified', 'pending', 'verified'],
      default: 'unverified',
    },
    emailVerified: { type: Boolean, default: false },
    tokenVersion: { type: Number, default: 0 },
    planTier: { type: String, enum: ['free', 'basic', 'premium'], default: 'free' },
    planExpiresAt: { type: Date },
    emailMarketingOptIn: { type: Boolean, default: false },
    suspended: { type: Boolean, default: false },
    suspendedAt: { type: Date },
    suspensionReason: { type: String, trim: true },
  },
  { timestamps: true },
);

// Cascade delete — MongoDB has no foreign-key/cascade support of its own,
// and a Property's `createdBy` is just an unenforced ObjectId reference.
// Without this, deleting a user (through the app) would silently orphan
// their listings and leads rather than actually removing them.
//
// IMPORTANT: this only fires when Mongoose itself performs the delete (i.e.
// through this app's code). A document removed directly in the Atlas UI or
// mongosh bypasses the app entirely, so nothing here runs for that case —
// there's no way to hook a raw database operation from application code.
// Deliberately does NOT include Payment — unlike Property/Lead (which are
// just content, fine to fully remove), payment/transaction records are
// financial history typically retained for accounting/dispute/audit
// purposes even after the account itself is gone. A deleted user's
// Payment rows are simply orphaned (their `user` ref points nowhere), not
// missing.
async function cascadeDeleteForUserIds(userIds: Types.ObjectId[]): Promise<void> {
  await SavedSearch.deleteMany({ userId: { $in: userIds } });
  await DeletedListing.deleteMany({ userId: { $in: userIds } });
  if (userIds.length === 0) return;
  const listings = await Property.find({ createdBy: { $in: userIds } }).select('media');
  await Promise.all([
    Property.deleteMany({ createdBy: { $in: userIds } }),
    Lead.deleteMany({ agent: { $in: userIds } }),
    PropertyEvent.deleteMany({ agent: { $in: userIds } }),
  ]);
  await deleteUnusedPhotos(listings.flatMap((l) => l.media));
}

userSchema.pre('findOneAndDelete', async function (next) {
  const user = await this.model.findOne(this.getFilter()).select('_id');
  if (user) await cascadeDeleteForUserIds([user._id]);
  next();
});

userSchema.pre('deleteOne', { document: true, query: false }, async function (next) {
  await cascadeDeleteForUserIds([this._id]);
  next();
});

userSchema.pre('deleteMany', async function (next) {
  const ids = await this.model.find(this.getFilter()).select('_id');
  await cascadeDeleteForUserIds(ids.map((u) => u._id));
  next();
});

export const User = model<IUser>('User', userSchema);

/** Strips sensitive fields before a user document is ever sent in a response. */
export function toPublicUser(user: IUser) {
  return {
    id: user._id.toString(),
    email: user.email,
    name: user.name,
    role: user.role,
    phone: user.phone,
    businessName: user.businessName,
    primaryLocation: user.primaryLocation,
    verificationStatus: user.verificationStatus,
    emailVerified: user.emailVerified,
    // The *effective* tier (getEffectivePlanTier), not the raw stored
    // field — showing "Premium" to a user whose pass quietly lapsed would
    // be actively misleading.
    planTier: getEffectivePlanTier(user),
    planExpiresAt: user.planExpiresAt,
    emailMarketingOptIn: user.emailMarketingOptIn,
    createdAt: user.createdAt,
  };
}

/**
 * Public agent-directory shape — deliberately excludes email/phone. Contact
 * details are only revealed via a listing's /contact endpoint, not a public directory
 * (Section 13.5: never expose sensitive agent/user info unnecessarily).
 */
export function toPublicAgent(user: IUser) {
  return {
    id: user._id.toString(),
    name: user.name,
    role: user.role,
    businessName: user.businessName,
    primaryLocation: user.primaryLocation,
    verificationStatus: user.verificationStatus,
    createdAt: user.createdAt,
  };
}
