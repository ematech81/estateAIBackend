import { env } from '../../config/env';
import { Property } from '../../models/Property';
import { SavedSearch } from '../../models/SavedSearch';
import { User } from '../../models/User';
import { sendSearchAlertEmail } from '../../services/email/email.service';
import { getEffectivePlanTier } from '../../services/plans/plan.service';
import { buildSearchFilter } from '../listings/listing.filter';

// Emails everyone whose saved search (with alerts on) matches a new listing.
// Each person gets at most one email per listing. Only verified addresses are
// emailed. Sequential, like the Premium broadcast: fine at this scale, needs a
// queue if the number of saved searches grows large.
export async function notifySearchAlerts(property: { _id: unknown; title: string }, posterId: string): Promise<void> {
  const searches = await SavedSearch.find({ alerts: true, userId: { $ne: posterId } });
  const matched = new Set<string>();

  for (const search of searches) {
    const userId = search.userId.toString();
    if (matched.has(userId)) continue;
    const filter = buildSearchFilter(search.filters);
    if (await Property.exists({ $and: [{ _id: property._id }, filter] })) matched.add(userId);
  }
  if (matched.size === 0) return;

  // Opted-in users already hear about every Premium listing; don't send twice.
  const poster = await User.findById(posterId);
  const broadcast = !!poster && getEffectivePlanTier(poster) === 'premium';

  const recipients = await User.find({
    _id: { $in: [...matched] },
    emailVerified: true,
    suspended: { $ne: true },
    ...(broadcast ? { emailMarketingOptIn: { $ne: true } } : {}),
  }).select('email name');
  const listingUrl = `${env.WEB_URL}/properties/${property._id}`;

  for (const recipient of recipients) {
    try {
      await sendSearchAlertEmail(recipient.email, recipient.name, property.title, listingUrl);
    } catch (err) {
      console.error('Search alert email failed for', recipient.email, err);
    }
  }
}
