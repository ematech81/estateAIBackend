// People (and the AI) write currencies many ways: "naira", "Naira", "₦", "ngn".
const CURRENCY_ALIASES: Record<string, string> = {
  ngn: 'NGN', naira: 'NGN', nairas: 'NGN', '₦': 'NGN', n: 'NGN',
  usd: 'USD', dollar: 'USD', dollars: 'USD', 'us$': 'USD', $: 'USD',
  gbp: 'GBP', pound: 'GBP', pounds: 'GBP', '£': 'GBP',
  eur: 'EUR', euro: 'EUR', euros: 'EUR', '€': 'EUR',
};

export function normalizeCurrency(currency: string): string {
  const key = currency.trim().toLowerCase().replace(/\.$/, '');
  return CURRENCY_ALIASES[key] ?? currency.trim().toUpperCase();
}
