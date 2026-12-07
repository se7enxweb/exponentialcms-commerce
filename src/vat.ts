/**
 * VAT and discounts as the kernel computes them (`eZSimplePrice`, `eZOrder`, `eZDefaultVATHandler`), with exact
 * arithmetic. For display and for checking: the server is the authority for every price it charges.
 */

import { addMoney, money, moneyRatio, parseDecimal, roundRatio, sumMoney, subtractMoney, type Money, type Ratio, type RoundingType } from './money.js';

/**
 * A percentage as the kernel gives it (a float such as 19 or 7.7; -1: unknown, computed as 0).
 *
 * @example
 * ```ts
 * import type { Percent } from '@exponentialcms/commerce';
 * import { vatForCountry } from '@exponentialcms/commerce';
 *
 * const vat: Percent = vatForCountry([{ country: '*', vatPercent: 19 }], 'DE'); // 19
 * ```
 */
export type Percent = number;

function percentRatio(percent: Percent): Ratio {
  if (!Number.isFinite(percent)) throw new RangeError(`not a percentage: ${percent}`);
  // the kernel computes an unknown VAT (-1) as 0
  if (percent === -1) return { n: 0n, d: 1n };
  if (percent < 0 || percent > 100) throw new RangeError(`a percentage must be 0 to 100 (or -1, unknown): ${percent}`);
  const text = Number(percent.toPrecision(12)).toString();
  return parseDecimal(text.includes('e') ? percent.toFixed(10) : text);
}

/** (100 + p) / 100 */
function plus(p: Ratio): Ratio {
  return { n: 100n * p.d + p.n, d: 100n * p.d };
}

/** (100 - p) / 100 */
function minus(p: Ratio): Ratio {
  return { n: 100n * p.d - p.n, d: 100n * p.d };
}

function times(a: Ratio, b: Ratio): Ratio {
  return { n: a.n * b.n, d: a.d * b.d };
}

function invert(a: Ratio): Ratio {
  return { n: a.d, d: a.n };
}

function toMoney(value: Ratio, like: Money, type: RoundingType, digits = like.fractionDigits): Money {
  return money(Number(roundRatio(value, digits, type)), like.currency, digits);
}

/**
 * The terms of a price: its VAT, whether the stored amount includes it, and the buyer's discount.
 *
 * @example
 * ```ts
 * import type { PriceTerms } from '@exponentialcms/commerce';
 * import { parseMoney, priceWithVat } from '@exponentialcms/commerce';
 *
 * const terms: PriceTerms = { vatPercent: 19, vatIncluded: true, discountPercent: 10 };
 * priceWithVat(parseMoney('119', 'EUR'), terms).grossDiscounted; // 107.10 EUR
 * ```
 */
export interface PriceTerms {
  /** The VAT percentage (-1: unknown, computed as 0, as the kernel does). */
  vatPercent: Percent;
  /** The stored amount includes VAT (the `ezprice` field's "price inc. VAT"). */
  vatIncluded: boolean;
  /** The buyer's discount percent (default 0). */
  discountPercent?: Percent;
  /** How results are rounded to the currency's digits (default round, half away from zero). */
  rounding?: RoundingType;
  /**
   * Round order lines as the kernel does: `eZOrder` rounds every line to two digits (`round(x, 2)`) whatever the
   * currency, so a line in JPY or KWD comes out with two fraction digits. Used by {@link lineTotal}; default false
   * (the currency's own digits).
   */
  kernelOrderRounding?: boolean;
}

/**
 * A unit price in all its forms, each rounded once from the exact value.
 *
 * @example
 * ```ts
 * import type { PriceBreakdown } from '@exponentialcms/commerce';
 * import { parseMoney, priceWithVat, toDecimal } from '@exponentialcms/commerce';
 *
 * const price: PriceBreakdown = priceWithVat(parseMoney('100', 'EUR'), { vatPercent: 19, vatIncluded: false });
 * toDecimal(price.gross); // '119.00'
 * ```
 */
export interface PriceBreakdown {
  /** The stored amount. */
  price: Money;
  net: Money;
  gross: Money;
  vat: Money;
  netDiscounted: Money;
  grossDiscounted: Money;
  vatPercent: Percent;
  discountPercent: Percent;
}

function exactNet(price: Money, terms: PriceTerms): Ratio {
  const base = moneyRatio(price);
  return terms.vatIncluded ? times(base, invert(plus(percentRatio(terms.vatPercent)))) : base;
}

function exactGross(price: Money, terms: PriceTerms): Ratio {
  const base = moneyRatio(price);
  return terms.vatIncluded ? base : times(base, plus(percentRatio(terms.vatPercent)));
}

/**
 * A stored price with VAT added or taken out and the discount applied, like `eZSimplePrice` (`inc_vat_price`,
 * `ex_vat_price`, `discount_price_inc_vat`, `discount_price_ex_vat`).
 *
 * @example
 * ```ts
 * import { priceWithVat, parseMoney } from '@exponentialcms/commerce';
 *
 * const p = priceWithVat(parseMoney('100', 'EUR'), { vatPercent: 19, vatIncluded: false, discountPercent: 10 });
 * // p.gross 119.00, p.net 100.00, p.grossDiscounted 107.10
 * ```
 */
export function priceWithVat(price: Money, terms: PriceTerms): PriceBreakdown {
  const type = terms.rounding ?? 'round';
  const discount = minus(percentRatio(terms.discountPercent ?? 0));
  const net = toMoney(exactNet(price, terms), price, type);
  const gross = toMoney(exactGross(price, terms), price, type);
  return {
    price,
    net,
    gross,
    vat: subtractMoney(gross, net),
    netDiscounted: toMoney(times(exactNet(price, terms), discount), price, type),
    grossDiscounted: toMoney(times(exactGross(price, terms), discount), price, type),
    vatPercent: terms.vatPercent === -1 ? 0 : terms.vatPercent,
    discountPercent: terms.discountPercent ?? 0,
  };
}

/**
 * One line of a basket or an order.
 *
 * @example
 * ```ts
 * import type { LineTotal } from '@exponentialcms/commerce';
 * import { lineTotal, parseMoney, toDecimal } from '@exponentialcms/commerce';
 *
 * const line: LineTotal = lineTotal(parseMoney('19.99', 'EUR'), 3, { vatPercent: 19, vatIncluded: true });
 * toDecimal(line.vat); // '9.58'
 * ```
 */
export interface LineTotal {
  quantity: number;
  vatPercent: Percent;
  discountPercent: Percent;
  net: Money;
  gross: Money;
  vat: Money;
}

/**
 * The total of a line like `eZOrder`: `quantity * unit price * (100 - discount) / 100`, with VAT added or taken out,
 * rounded once (net and gross each; VAT is their difference) to the currency's digits. The kernel itself rounds order
 * lines to two digits for every currency (`round(x, 2)` in eZOrder); pass `kernelOrderRounding: true` to get exactly
 * that (for EUR and USD both agree).
 *
 * @example
 * ```ts
 * import { lineTotal, parseMoney } from '@exponentialcms/commerce';
 *
 * const line = lineTotal(parseMoney('19.99', 'EUR'), 3, { vatPercent: 19, vatIncluded: true });
 * // line.gross 59.97, line.net 50.39, line.vat 9.58
 * ```
 */
export function lineTotal(unitPrice: Money, quantity: number, terms: PriceTerms): LineTotal {
  if (!Number.isSafeInteger(quantity) || quantity < 0) throw new RangeError(`a quantity is a whole number of 0 or more: ${quantity}`);
  const type = terms.rounding ?? 'round';
  const factor = times({ n: BigInt(quantity), d: 1n }, minus(percentRatio(terms.discountPercent ?? 0)));
  const digits = terms.kernelOrderRounding ? 2 : unitPrice.fractionDigits;
  const net = toMoney(times(exactNet(unitPrice, terms), factor), unitPrice, type, digits);
  const gross = toMoney(times(exactGross(unitPrice, terms), factor), unitPrice, type, digits);
  return {
    quantity,
    vatPercent: terms.vatPercent === -1 ? 0 : terms.vatPercent,
    discountPercent: terms.discountPercent ?? 0,
    net,
    gross,
    vat: subtractMoney(gross, net),
  };
}

/**
 * The VAT of one percentage over several lines.
 *
 * @example
 * ```ts
 * import type { VatLine } from '@exponentialcms/commerce';
 * import { lineTotal, parseMoney, vatLines } from '@exponentialcms/commerce';
 *
 * const lines = [lineTotal(parseMoney('10', 'EUR'), 2, { vatPercent: 19, vatIncluded: false })];
 * const vat: VatLine[] = vatLines(lines); // one line per percentage
 * ```
 */
export interface VatLine {
  percent: Percent;
  net: Money;
  vat: Money;
  gross: Money;
}

/**
 * Groups lines by VAT percentage (the VAT summary of an invoice), lowest percentage first.
 *
 * @example
 * ```ts
 * import { vatLines } from '@exponentialcms/commerce';
 *
 * const summary = vatLines([line19, line7]);
 * declare const line19: import('@exponentialcms/commerce').LineTotal;
 * declare const line7: import('@exponentialcms/commerce').LineTotal;
 * ```
 */
export function vatLines(lines: readonly Pick<LineTotal, 'vatPercent' | 'net' | 'gross'>[]): VatLine[] {
  const groups = new Map<number, VatLine>();
  for (const line of lines) {
    const found = groups.get(line.vatPercent);
    if (found) {
      found.net = addMoney(found.net, line.net);
      found.gross = addMoney(found.gross, line.gross);
      found.vat = subtractMoney(found.gross, found.net);
    } else {
      groups.set(line.vatPercent, { percent: line.vatPercent, net: line.net, gross: line.gross, vat: subtractMoney(line.gross, line.net) });
    }
  }
  return [...groups.values()].sort((a, b) => a.percent - b.percent);
}

/**
 * The totals of lines and a shipping cost.
 *
 * @example
 * ```ts
 * import type { Totals } from '@exponentialcms/commerce';
 * import { lineTotal, parseMoney, toDecimal, totals } from '@exponentialcms/commerce';
 *
 * const line = lineTotal(parseMoney('10', 'EUR'), 2, { vatPercent: 19, vatIncluded: false });
 * const sum: Totals = totals([line], 'EUR');
 * toDecimal(sum.totalGross); // '23.80'
 * ```
 */
export interface Totals {
  subtotalNet: Money;
  subtotalGross: Money;
  totalNet: Money;
  totalVat: Money;
  totalGross: Money;
  vat: VatLine[];
}

/**
 * Sums lines (and a shipping cost with its own VAT) like the kernel: the totals are the sums of the rounded lines.
 *
 * @example
 * ```ts
 * import { totals } from '@exponentialcms/commerce';
 *
 * const t = totals([line], 'EUR', { net: shippingNet, gross: shippingGross, vatPercent: 19 });
 * declare const line: import('@exponentialcms/commerce').LineTotal;
 * declare const shippingNet: import('@exponentialcms/commerce').Money;
 * declare const shippingGross: import('@exponentialcms/commerce').Money;
 * ```
 */
export function totals(lines: readonly Pick<LineTotal, 'vatPercent' | 'net' | 'gross'>[], currency: string, shipping?: { net: Money; gross: Money; vatPercent: Percent }): Totals {
  const subtotalNet = sumMoney(lines.map((l) => l.net), currency, lines[0]?.net.fractionDigits);
  const subtotalGross = sumMoney(lines.map((l) => l.gross), currency, lines[0]?.gross.fractionDigits);
  const all = shipping ? [...lines, shipping] : [...lines];
  const totalNet = shipping ? addMoney(subtotalNet, shipping.net) : subtotalNet;
  const totalGross = shipping ? addMoney(subtotalGross, shipping.gross) : subtotalGross;
  return { subtotalNet, subtotalGross, totalNet, totalGross, totalVat: subtractMoney(totalGross, totalNet), vat: vatLines(all) };
}

/**
 * A VAT rule as `shop/vatrules` keeps it: a country (or `*`), product category ids (empty: any) and the VAT.
 *
 * @example
 * ```ts
 * import type { VatRule } from '@exponentialcms/commerce';
 * import { vatForCountry } from '@exponentialcms/commerce';
 *
 * const rules: VatRule[] = [
 *   { country: '*', vatPercent: 19, vatName: 'Standard' },
 *   { country: 'AT', vatPercent: 20 },
 *   { country: 'DE', categories: [3], vatPercent: 7, vatName: 'Reduced' },
 * ];
 * vatForCountry(rules, 'DE', 3); // 7
 * ```
 */
export interface VatRule {
  country: string;
  categories?: readonly number[];
  vatPercent: Percent;
  /** The VAT type's name (shown to people). */
  vatName?: string;
}

/**
 * The VAT percentage for a country and product category, chosen like `eZDefaultVATHandler::chooseVatType()`: an
 * exact country scores 2, `*` scores 1; a listed category scores 2, a rule without categories 1; the score is
 * `country * 2 + category - 2`, the first rule with the highest score wins, and no matching rule is 0 % (the
 * kernel's "None"). The rules are not in the API: the application supplies them (the same as in the shop's setup).
 *
 * @example
 * ```ts
 * import { vatForCountry } from '@exponentialcms/commerce';
 *
 * const rules = [{ country: '*', vatPercent: 19 }, { country: 'AT', vatPercent: 20 }, { country: 'DE', categories: [2], vatPercent: 7 }];
 * vatForCountry(rules, 'AT');      // 20
 * vatForCountry(rules, 'DE', 2);   // 7 (books)
 * vatForCountry(rules, undefined); // 19
 * ```
 */
export function vatForCountry(rules: readonly VatRule[], country: string | null | undefined, categoryId?: number | null): Percent {
  return chooseVatRule(rules, country, categoryId)?.vatPercent ?? 0;
}

/**
 * The VAT rule {@link vatForCountry} chooses, or undefined when none matches.
 *
 * @example
 * ```ts
 * import { chooseVatRule } from '@exponentialcms/commerce';
 *
 * chooseVatRule([{ country: 'DE', vatPercent: 19, vatName: 'Standard' }], 'DE')?.vatName; // 'Standard'
 * ```
 */
export function chooseVatRule(rules: readonly VatRule[], country: string | null | undefined, categoryId?: number | null): VatRule | undefined {
  const wanted = country ? country : '*';
  let best: VatRule | undefined;
  let bestScore = 0;
  for (const rule of rules) {
    const countryMatch = rule.country === '*' ? 1 : rule.country === wanted ? 2 : 0;
    const categories = rule.categories ?? [];
    const categoryMatch = categories.length === 0 ? 1 : categoryId !== undefined && categoryId !== null && categories.includes(categoryId) ? 2 : 0;
    const score = countryMatch && categoryMatch ? countryMatch * 2 + categoryMatch - 2 : 0;
    if (score > bestScore) {
      best = rule;
      bestScore = score;
    }
  }
  return best;
}
