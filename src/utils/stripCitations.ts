// AI writing tools often leave citation markup such as <cite index="1-1">...</cite>
// in text pasted into the blog editor. Drop the tags and keep the words.
const CITE_TAG = /<\/?(?:[a-z]+:)?cite\b[^<>]*>/gi;

export function stripCitations(text: string): string {
  return text.replace(CITE_TAG, '');
}
