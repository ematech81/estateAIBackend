import { Property } from '../../src/models/Property';

// Skips the admin review for tests that are about something else: every listing
// created in the suite is live at once. The review itself is in review.test.ts.
// Captured before any spying, so a second call can't wrap the spy in itself.
const create = Property.create.bind(Property) as (doc: object) => Promise<unknown>;

export function autoApprove(): void {
  jest.spyOn(Property, 'create').mockImplementation(((doc: object) =>
    create({ ...doc, status: 'active', needsReview: false, approvedAt: new Date() })) as never);
}
