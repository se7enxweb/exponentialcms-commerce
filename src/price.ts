/**
 * Prices of content as today's API answers them: an `ezprice` field is `Price { price incVat exVat vatPercent }`, an
 * `ezmultiprice` field `[CurrencyPrice!]! { currency value type }`, an option `additionalPrice`. The types are
 * structural, the same shapes as `@exponentialcms/datatypes`.
 */

import { parseMoney, addMoney, type Money } from './money.js';
import { priceWithVat, vatForCountry, type Percent, type PriceBreakdown, type VatRule } from './vat.js';

/**
 * The GraphQL value of an `ezprice` field (`Price`).
 *
 * @example
 * ```ts
 * import type { PriceValue } from '@exponentialcms/commerce';
 * import { readPrice } from '@exponentialcms/commerce';
 *
 * const value: PriceValue = { price: 119, incVat: 119, exVat: 100, vatPercent: 19 };
 * readPrice(value, 'EUR')?.net; // 100.00 EUR
 * ```
 */
export interface PriceValue {
  price: number | null;
  incVat: number | null;
  exVat: number | null;
  vatPercent: number | null;
}

/**
 * One price of an `ezmultiprice` field (`CurrencyPrice`): type 1 custom (entered), 2 auto (converted).
 *
 * @example
 * ```ts
 * import type { CurrencyPriceValue } from '@exponentialcms/commerce';
 * import { readMultiPrice } from '@exponentialcms/commerce';
 *
 * const values: CurrencyPriceValue[] = [{ currency: 'EUR', value: 19.9, type: 1 }, { currency: 'USD', value: 21.5, type: 2 }];
 * readMultiPrice(values, 'EUR'); // 19.90 EUR
 * ```
 */
export interface CurrencyPriceValue {
  currency: string;
  value: number | null;
  type: number | null;
}

/**
 * An option of an `ezoption`/`ezmultioption` field with the price it adds.
 *
 * @example
 * ```ts
 * import type { OptionValue } from '@exponentialcms/commerce';
 * import { parseMoney, priceWithOptions } from '@exponentialcms/commerce';
 *
 * const sizes: OptionValue[] = [{ id: 1, value: 'Small', additionalPrice: 0 }, { id: 2, value: 'Large', additionalPrice: 1.5 }];
 * priceWithOptions(parseMoney('10', 'EUR'), sizes, [2]); // 11.50 EUR
 * ```
 */
export interface OptionValue {
  id: number | null;
  value?: string | null;
  additionalPrice: number | null;
}

/**
 * A price read from a field.
 *
 * @example
 * ```ts
 * import type { ProductPriceInfo } from '@exponentialcms/commerce';
 * import { readPrice, toDecimal } from '@exponentialcms/commerce';
 *
 * const info: ProductPriceInfo | undefined = readPrice({ price: 100, incVat: 119, exVat: 100, vatPercent: 19 }, 'EUR');
 * if (info) console.log(toDecimal(info.gross), info.vatIncluded); // '119.00' false
 * ```
 */
export interface ProductPriceInfo {
  currency: string;
  /** The amount stored in the field. */
  stored: Money;
  net: Money;
  gross: Money;
  /** The VAT percentage the API answered (or the one given), -1 mapped to 0. */
  vatPercent: Percent;
  /** Whether the stored amount includes VAT (net and gross tell: the stored amount equals gross). */
  vatIncluded: boolean;
}

/**
 * Reads an `ezprice` value into exact money. The currency is not in the value: it is the site locale's currency
 * (`eZLocale::currencyShortName()`), which the application knows. Answers undefined for an empty field.
 *
 * Note: `vatPercent` is computed by the server for the API caller, not for your visitor's country; use
 * {@link priceForCountry} to show another country's VAT.
 *
 * @example
 * ```ts
 * import { readPrice, formatMoney } from '@exponentialcms/commerce';
 *
 * const info = readPrice({ price: 119, incVat: 119, exVat: 100, vatPercent: 19 }, 'EUR');
 * formatMoney(info!.gross, 'de-DE'); // '119,00 €'
 * ```
 */
export function readPrice(value: PriceValue | null | undefined, currency: string): ProductPriceInfo | undefined {
  if (!value || value.price === null || !Number.isFinite(value.price)) return undefined;
  const stored = parseMoney(value.price, currency);
  const vatPercent = value.vatPercent === null || value.vatPercent === -1 ? 0 : value.vatPercent;
  const gross = value.incVat !== null && Number.isFinite(value.incVat) ? parseMoney(value.incVat, currency) : stored;
  const net = value.exVat !== null && Number.isFinite(value.exVat) ? parseMoney(value.exVat, currency) : stored;
  // inc. VAT when the stored amount is the gross one and VAT is not zero (with 0 % both read the same)
  const vatIncluded = vatPercent !== 0 && stored.minor === gross.minor && gross.minor !== net.minor;
  return { currency, stored, net, gross, vatPercent, vatIncluded };
}

/**
 * The price of an `ezprice` value for a visitor's country: the VAT percentage chosen from your VAT rules (as the
 * kernel would for that country), then gross and net recomputed from the stored amount, with an optional discount.
 * For display: the basket's price (the proposed `productPrice`) is what the server charges.
 *
 * @example
 * ```ts
 * import { priceForCountry } from '@exponentialcms/commerce';
 *
 * const rules = [{ country: '*', vatPercent: 19 }, { country: 'AT', vatPercent: 20 }];
 * const p = priceForCountry({ price: 100, incVat: 119, exVat: 100, vatPercent: 19 }, 'EUR', { rules, country: 'AT', vatIncluded: false });
 * // p.gross 120.00
 * ```
 */
export function priceForCountry(
  value: PriceValue | null | undefined,
  currency: string,
  options: { rules: readonly VatRule[]; country: string | null | undefined; categoryId?: number | null; vatIncluded?: boolean; discountPercent?: number },
): PriceBreakdown | undefined {
  const info = readPrice(value, currency);
  if (!info) return undefined;
  return priceWithVat(info.stored, {
    vatPercent: vatForCountry(options.rules, options.country, options.categoryId),
    vatIncluded: options.vatIncluded ?? info.vatIncluded,
    discountPercent: options.discountPercent ?? 0,
  });
}

/**
 * The price of one currency of an `ezmultiprice` value, or undefined when the field has none for it. A custom
 * price (type 1) is preferred over an automatic one (type 2) should both be present.
 *
 * @example
 * ```ts
 * import { readMultiPrice } from '@exponentialcms/commerce';
 *
 * readMultiPrice([{ currency: 'EUR', value: 19.9, type: 1 }, { currency: 'USD', value: 21.5, type: 2 }], 'USD');
 * // { currency: 'USD', minor: 2150, fractionDigits: 2 }
 * ```
 */
export function readMultiPrice(values: readonly CurrencyPriceValue[] | null | undefined, currency: string): Money | undefined {
  const matching = (values ?? []).filter((v) => v.currency === currency && v.value !== null && Number.isFinite(v.value));
  const chosen = matching.find((v) => v.type === 1) ?? matching[0];
  return chosen && chosen.value !== null ? parseMoney(chosen.value, currency) : undefined;
}

/**
 * The currencies an `ezmultiprice` value has prices in, in its order, once each.
 *
 * @example
 * ```ts
 * import { multiPriceCurrencies } from '@exponentialcms/commerce';
 *
 * multiPriceCurrencies([{ currency: 'EUR', value: 1, type: 1 }, { currency: 'USD', value: 1, type: 2 }]); // ['EUR', 'USD']
 * ```
 */
export function multiPriceCurrencies(values: readonly CurrencyPriceValue[] | null | undefined): string[] {
  return [...new Set((values ?? []).filter((v) => v.value !== null).map((v) => v.currency))];
}

/**
 * A base price plus the `additionalPrice` of the chosen options (as the kernel adds option prices to the item).
 * Unknown option ids are ignored here; the server refuses them when an item is added.
 *
 * @example
 * ```ts
 * import { priceWithOptions, parseMoney } from '@exponentialcms/commerce';
 *
 * priceWithOptions(parseMoney('10', 'EUR'), [{ id: 2, value: 'Large', additionalPrice: 1.5 }], [2]); // 11.50 EUR
 * ```
 */
export function priceWithOptions(base: Money, options: readonly OptionValue[], chosen: readonly number[]): Money {
  const extras = options
    .filter((o) => o.id !== null && chosen.includes(o.id) && o.additionalPrice !== null && Number.isFinite(o.additionalPrice))
    .map((o) => parseMoney(o.additionalPrice ?? 0, base.currency, { fractionDigits: base.fractionDigits }));
  return extras.length === 0 ? base : addMoney(base, ...extras);
}
