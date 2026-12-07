/**
 * Exact money: an amount is an integer count of the currency's minor unit (cents), never a float. The kernel keeps
 * prices as floats and rounds with `shop.ini [MathSettings]`; the helpers here read those floats without their noise
 * and round like the kernel, but with exact decimal arithmetic.
 */

/**
 * An amount of money in the minor unit of its currency: `{ currency: 'EUR', minor: 1999, fractionDigits: 2 }` is 19.99 EUR.
 *
 * @example
 * ```ts
 * import type { Money } from '@exponentialcms/commerce';
 * import { formatMoney, toDecimal } from '@exponentialcms/commerce';
 *
 * const price: Money = { currency: 'EUR', minor: 1999, fractionDigits: 2 };
 * toDecimal(price);            // '19.99'
 * formatMoney(price, 'en-US'); // '€19.99'
 * ```
 */
export interface Money {
  /** ISO 4217 code, upper case. */
  readonly currency: string;
  /** The amount in minor units (a safe integer, may be negative). */
  readonly minor: number;
  /** Digits after the decimal point (2 for EUR, 0 for JPY). */
  readonly fractionDigits: number;
}

/**
 * How a value is rounded: the kernel's `[MathSettings] RoundingType` (none, round, ceil, floor).
 *
 * @example
 * ```ts
 * import type { RoundingType } from '@exponentialcms/commerce';
 * import { parseMoney } from '@exponentialcms/commerce';
 *
 * const type: RoundingType = 'ceil';
 * parseMoney('1.001', 'EUR', { type }); // 1.01 EUR
 * ```
 */
export type RoundingType = 'none' | 'round' | 'ceil' | 'floor';

/**
 * The kernel's rounding settings: `RoundingType`, `RoundingPrecision` (digits kept) and `RoundingTarget` (forces the
 * last digits: precision 2 and target 5 make 89.468543 into 89.45, target 99 into 89.99; false: none).
 *
 * @example
 * ```ts
 * import type { RoundingOptions } from '@exponentialcms/commerce';
 * import { kernelRound } from '@exponentialcms/commerce';
 *
 * // shop.ini [MathSettings] RoundingType=round, RoundingPrecision=2, RoundingTarget=5
 * const settings: RoundingOptions = { type: 'round', precision: 2, target: 5 };
 * kernelRound('89.468543', settings); // '89.45'
 * ```
 */
export interface RoundingOptions {
  type?: RoundingType;
  precision?: number;
  target?: string | number | false;
}

/**
 * An exact rational number n / d (d > 0).
 *
 * @example
 * ```ts
 * import type { Ratio } from '@exponentialcms/commerce';
 * import { multiplyMoney, parseMoney } from '@exponentialcms/commerce';
 *
 * const third: Ratio = { n: 1n, d: 3n };
 * multiplyMoney(parseMoney('10', 'EUR'), third); // 3.33 EUR, rounded once
 * ```
 */
export interface Ratio {
  n: bigint;
  d: bigint;
}

const CURRENCY = /^[A-Z]{3}$/;
const DECIMAL = /^([+-]?)(\d+)(?:\.(\d*))?$/;
const digitCache = new Map<string, number>();

/**
 * The number of digits after the decimal point of a currency, from `Intl` (2 for EUR and USD, 0 for JPY, 3 for
 * KWD). Throws a TypeError for anything that is not a three-letter upper case code.
 *
 * @example
 * ```ts
 * import { currencyDigits } from '@exponentialcms/commerce';
 *
 * currencyDigits('EUR'); // 2
 * currencyDigits('JPY'); // 0
 * ```
 */
export function currencyDigits(currency: string): number {
  if (!CURRENCY.test(currency)) throw new TypeError(`not a currency code (three upper case letters): ${JSON.stringify(currency)}`);
  const cached = digitCache.get(currency);
  if (cached !== undefined) return cached;
  let digits: number;
  try {
    digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    digits = 2;
  }
  digitCache.set(currency, digits);
  return digits;
}

function checkDigits(fractionDigits: number): number {
  if (!Number.isInteger(fractionDigits) || fractionDigits < 0 || fractionDigits > 8) {
    throw new RangeError(`fractionDigits must be an integer from 0 to 8: ${fractionDigits}`);
  }
  return fractionDigits;
}

/**
 * Money from an integer count of minor units.
 *
 * @example
 * ```ts
 * import { money } from '@exponentialcms/commerce';
 *
 * const price = money(1999, 'EUR'); // 19.99 EUR
 * ```
 */
export function money(minor: number, currency: string, fractionDigits = currencyDigits(currency)): Money {
  if (!Number.isSafeInteger(minor)) throw new RangeError(`minor units must be a safe integer: ${minor}`);
  currencyDigits(currency);
  return { currency, minor: minor === 0 ? 0 : minor, fractionDigits: checkDigits(fractionDigits) };
}

/**
 * Reads a decimal string ("19.99", "-0.5", "12") as an exact ratio. Throws a TypeError for anything else (no
 * exponents, no thousands separators).
 *
 * @example
 * ```ts
 * import { parseDecimal } from '@exponentialcms/commerce';
 *
 * parseDecimal('7.7'); // { n: 77n, d: 10n }
 * ```
 */
export function parseDecimal(value: string): Ratio {
  const match = DECIMAL.exec(value.trim());
  if (!match) throw new TypeError(`not a decimal number: ${JSON.stringify(value)}`);
  const fraction = match[3] ?? '';
  const n = BigInt((match[2] ?? '0') + fraction) * (match[1] === '-' ? -1n : 1n);
  return { n, d: 10n ** BigInt(fraction.length) };
}

/**
 * The exact decimal a float of the kernel means: 19.99 is stored as 19.989999999999998, and
 * `cleanFloat(19.989999999999998)` answers "19.99" (15 significant digits, as PHP prints a float).
 *
 * @example
 * ```ts
 * import { cleanFloat } from '@exponentialcms/commerce';
 *
 * cleanFloat(0.1 + 0.2); // '0.3'
 * ```
 */
export function cleanFloat(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError(`not a finite number: ${value}`);
  if (value === 0) return '0';
  // the shortest text of the 15-digit value, with an exponent (1e-7, 1.5e+21) written out
  const text = String(Number(value.toPrecision(15)));
  const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!match) return text;
  const digits = (match[2] ?? '') + (match[3] ?? '');
  const point = (match[2] ?? '').length + Number(match[4]);
  const whole = point <= 0 ? `0.${'0'.repeat(-point)}${digits}` : point >= digits.length ? digits + '0'.repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return `${match[1] ?? ''}${whole}`;
}

function toRatio(value: string | number | Ratio): Ratio {
  if (typeof value === 'object') return value;
  return parseDecimal(typeof value === 'number' ? cleanFloat(value) : value);
}

/** Rounds n / d to an integer, by type ('none' and 'round' round half away from zero; ceil and floor as in math). */
function roundToInteger(r: Ratio, type: RoundingType): bigint {
  const negative = r.n < 0n;
  const magnitude = negative ? -r.n : r.n;
  const quotient = magnitude / r.d;
  const remainder = magnitude % r.d;
  if (remainder === 0n) return negative ? -quotient : quotient;
  switch (type) {
    case 'ceil':
      return negative ? -quotient : quotient + 1n;
    case 'floor':
      return negative ? -(quotient + 1n) : quotient;
    default: {
      const up = remainder * 2n >= r.d ? quotient + 1n : quotient;
      return negative ? -up : up;
    }
  }
}

/**
 * Rounds an exact value to `digits` decimals and answers the integer count of 10^-digits units:
 * `roundRatio({ n: 1999n, d: 1000n }, 2)` is 200n (2.00).
 *
 * @example
 * ```ts
 * import { roundRatio, parseDecimal } from '@exponentialcms/commerce';
 *
 * roundRatio(parseDecimal('1.005'), 2); // 101n (half away from zero, exact)
 * ```
 */
export function roundRatio(value: Ratio, digits: number, type: RoundingType = 'round'): bigint {
  return roundToInteger({ n: value.n * 10n ** BigInt(digits), d: value.d }, type);
}

function toSafe(value: bigint): number {
  const out = Number(value);
  if (!Number.isSafeInteger(out)) throw new RangeError(`amount out of range: ${value}`);
  return out;
}

/**
 * Money from a decimal amount: a string ("19.99") read exactly, or a float of the kernel read without its noise.
 * More digits than the currency has are rounded half away from zero, or with `type`.
 *
 * @example
 * ```ts
 * import { parseMoney } from '@exponentialcms/commerce';
 *
 * parseMoney('19.99', 'EUR');            // { currency: 'EUR', minor: 1999, fractionDigits: 2 }
 * parseMoney(19.989999999999998, 'EUR'); // the same
 * parseMoney('1000', 'JPY');             // { currency: 'JPY', minor: 1000, fractionDigits: 0 }
 * ```
 */
export function parseMoney(amount: string | number, currency: string, options: { fractionDigits?: number; type?: RoundingType } = {}): Money {
  const digits = checkDigits(options.fractionDigits ?? currencyDigits(currency));
  return money(toSafe(roundRatio(toRatio(amount), digits, options.type ?? 'round')), currency, digits);
}

/**
 * The exact decimal string of an amount: "19.99", "-0.50", "1000".
 *
 * @example
 * ```ts
 * import { money, toDecimal } from '@exponentialcms/commerce';
 *
 * toDecimal(money(1999, 'EUR')); // '19.99'
 * ```
 */
export function toDecimal(value: Money): string {
  const negative = value.minor < 0;
  const digits = Math.abs(value.minor).toString().padStart(value.fractionDigits + 1, '0');
  const whole = value.fractionDigits === 0 ? digits : digits.slice(0, -value.fractionDigits);
  const fraction = value.fractionDigits === 0 ? '' : `.${digits.slice(-value.fractionDigits)}`;
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

/**
 * The amount as an exact ratio.
 *
 * @example
 * ```ts
 * import { moneyRatio, parseMoney } from '@exponentialcms/commerce';
 *
 * moneyRatio(parseMoney('19.99', 'EUR')); // { n: 1999n, d: 100n }
 * ```
 */
export function moneyRatio(value: Money): Ratio {
  return { n: BigInt(value.minor), d: 10n ** BigInt(value.fractionDigits) };
}

function same(a: Money, b: Money): void {
  if (a.currency !== b.currency || a.fractionDigits !== b.fractionDigits) {
    throw new TypeError(`cannot mix ${a.currency}/${a.fractionDigits} and ${b.currency}/${b.fractionDigits}`);
  }
}

/**
 * The sum of amounts of one currency (TypeError for mixed currencies).
 *
 * @example
 * ```ts
 * import { addMoney, money } from '@exponentialcms/commerce';
 *
 * addMoney(money(1000, 'EUR'), money(250, 'EUR')); // 12.50 EUR
 * ```
 */
export function addMoney(first: Money, ...rest: Money[]): Money {
  let minor = BigInt(first.minor);
  for (const item of rest) {
    same(first, item);
    minor += BigInt(item.minor);
  }
  return money(toSafe(minor), first.currency, first.fractionDigits);
}

/**
 * `a - b` (TypeError for mixed currencies).
 *
 * @example
 * ```ts
 * import { subtractMoney, money } from '@exponentialcms/commerce';
 *
 * subtractMoney(money(1000, 'EUR'), money(250, 'EUR')); // 7.50 EUR
 * ```
 */
export function subtractMoney(a: Money, b: Money): Money {
  same(a, b);
  return money(toSafe(BigInt(a.minor) - BigInt(b.minor)), a.currency, a.fractionDigits);
}

/**
 * The sum of a list; zero of `currency` for an empty list.
 *
 * @example
 * ```ts
 * import { sumMoney, money } from '@exponentialcms/commerce';
 *
 * sumMoney([money(100, 'EUR'), money(200, 'EUR')], 'EUR'); // 3.00 EUR
 * ```
 */
export function sumMoney(values: readonly Money[], currency: string, fractionDigits = currencyDigits(currency)): Money {
  const zero = money(0, currency, fractionDigits);
  return values.length === 0 ? zero : addMoney(zero, ...values);
}

/**
 * Multiplies an amount by an exact factor (a quantity, "1.077", a ratio) and rounds once to the currency's digits.
 *
 * @example
 * ```ts
 * import { multiplyMoney, money } from '@exponentialcms/commerce';
 *
 * multiplyMoney(money(1999, 'EUR'), 3);       // 59.97 EUR
 * multiplyMoney(money(1000, 'EUR'), '1.077'); // 10.77 EUR
 * ```
 */
export function multiplyMoney(value: Money, factor: number | string | Ratio, type: RoundingType = 'round'): Money {
  const f = typeof factor === 'number' && Number.isInteger(factor) ? { n: BigInt(factor), d: 1n } : toRatio(factor);
  return money(toSafe(roundToInteger({ n: BigInt(value.minor) * f.n, d: f.d }, type)), value.currency, value.fractionDigits);
}

/**
 * Compares two amounts of one currency: negative, 0 or positive.
 *
 * @example
 * ```ts
 * import { compareMoney, money } from '@exponentialcms/commerce';
 *
 * [money(5, 'EUR'), money(1, 'EUR')].sort(compareMoney);
 * ```
 */
export function compareMoney(a: Money, b: Money): number {
  same(a, b);
  return a.minor === b.minor ? 0 : a.minor < b.minor ? -1 : 1;
}

/**
 * Whether two amounts are the same currency and amount.
 *
 * @example
 * ```ts
 * import { equalsMoney, money } from '@exponentialcms/commerce';
 *
 * equalsMoney(money(100, 'EUR'), money(100, 'EUR')); // true
 * ```
 */
export function equalsMoney(a: Money, b: Money): boolean {
  return a.currency === b.currency && a.fractionDigits === b.fractionDigits && a.minor === b.minor;
}

/**
 * Formats an amount for people with `Intl.NumberFormat` (the currency's symbol and the locale's separators).
 *
 * @example
 * ```ts
 * import { formatMoney, money } from '@exponentialcms/commerce';
 *
 * formatMoney(money(123456, 'EUR'), 'de-DE'); // '1.234,56 €'
 * formatMoney(money(1999, 'USD'), 'en-US');   // '$19.99'
 * ```
 */
export function formatMoney(value: Money, locale?: string | string[], options: Intl.NumberFormatOptions = {}): string {
  const format = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: value.currency,
    minimumFractionDigits: value.fractionDigits,
    maximumFractionDigits: value.fractionDigits,
    ...options,
  });
  // the exact decimal string (Intl.NumberFormat v3 formats a string without going through a float)
  return (format.format as (value: number | bigint | string) => string)(toDecimal(value));
}

/**
 * Rounds a decimal as the kernel's `eZPHPMath` does for `[MathSettings]` (what `eZCurrencyConverter` applies to
 * automatic prices), step by step: `round` is PHP's round (half away from zero) to `precision` digits; `ceil` and
 * `floor` work on the digits of the number's text, and when the number has fewer fraction digits than `precision`
 * they lower the precision to that count (`$fractLen < $precision`), which also changes where a `target` lands; the
 * ceiling of -x is minus the floor of x. Then `adjustFractPart()` puts the `target` digits last, keeping the integer
 * part with its sign. Answers a decimal string. The value is read as the kernel would print its float (14
 * significant digits, no trailing zeros); arithmetic is exact, so a float that is not exact (1.005) may differ by one
 * unit from the kernel.
 *
 * @example
 * ```ts
 * import { kernelRound } from '@exponentialcms/commerce';
 *
 * kernelRound('89.468543', { type: 'round', precision: 2 });              // '89.47'
 * kernelRound('89.468543', { type: 'round', precision: 2, target: 5 });   // '89.45'
 * kernelRound('89.468543', { type: 'floor', precision: 2, target: 99 });  // '89.99'
 * kernelRound('89.4', { type: 'ceil', precision: 2, target: 5 });         // '89.5' (one fraction digit: precision 1)
 * ```
 */
export function kernelRound(value: string | number, options: RoundingOptions = {}): string {
  const type = options.type ?? 'round';
  const text = phpText(value);
  if (type === 'none') return text;
  const precision = options.precision ?? 2;
  if (!Number.isInteger(precision) || precision < 0 || precision > 12) throw new RangeError(`precision must be 0 to 12: ${precision}`);
  const target = options.target === undefined || options.target === false || !/^\d+$/.test(String(options.target)) ? undefined : String(options.target);
  if (type === 'ceil') return phpCeil(text, precision, target);
  if (type === 'floor') return phpFloor(text, precision, target);
  return adjustFractPart(exactText({ n: roundRatio(parseDecimal(text), precision, 'round'), d: 10n ** BigInt(precision) }), precision, target);
}

/** The text of a value as PHP prints the kernel's float: 14 significant digits, no exponent, no trailing zeros. */
function phpText(value: string | number): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError(`not a finite number: ${value}`);
    return exactText(parseDecimal(cleanFloat(Number(value.toPrecision(14)))));
  }
  return exactText(parseDecimal(value));
}

/** The exact, shortest decimal text of a ratio whose denominator is a power of ten (or that ends within 24 digits). */
function exactText(value: Ratio): string {
  const text = unitsToDecimal(roundRatio(value, 24), 24);
  const trimmed = text.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '-0' ? '0' : trimmed;
}

const intPart = (text: string): bigint => BigInt(text.split('.')[0] ?? '0');
/** eZPHPMath::fractval(): the fraction digits (up to `length`), or '0' for a number without a point (PHP's int 0). */
const fractval = (text: string, length?: number): string => {
  const dot = text.indexOf('.');
  if (dot < 0) return '0';
  const digits = text.slice(dot + 1);
  return length === undefined ? digits : digits.slice(0, length);
};
const negate = (text: string): string => (text.startsWith('-') ? text.slice(1) : text === '0' ? '0' : `-${text}`);
const plusFraction = (whole: bigint, digits: string, precision: number): Ratio => {
  const d = 10n ** BigInt(precision);
  return { n: whole * d + (digits === '' ? 0n : BigInt(digits)), d };
};

function phpCeil(text: string, precision: number, target: string | undefined): string {
  if (text.startsWith('-')) return negate(phpFloor(text.slice(1), precision, target));
  const fractStr = fractval(text);
  let fractPart = BigInt(fractStr.slice(0, precision) || '0');
  if (fractStr.length > precision && /[1-9]/.test(fractStr.slice(precision))) fractPart += 1n;
  const p = fractStr.length < precision ? fractStr.length : precision;
  const d = 10n ** BigInt(p);
  return adjustFractPart(exactText({ n: intPart(text) * d + fractPart, d }), p, target);
}

function phpFloor(text: string, precision: number, target: string | undefined): string {
  if (text.startsWith('-')) return negate(phpCeil(text.slice(1), precision, target));
  const fractPart = fractval(text, precision);
  const p = fractPart.length < precision ? fractPart.length : precision;
  return adjustFractPart(exactText(plusFraction(intPart(text), fractPart, p)), p, target);
}

/** eZPHPMath::adjustFractPart(): the integer part (sign kept) + the first precision - len(target) digits + target. */
function adjustFractPart(text: string, precision: number, target: string | undefined): string {
  if (target === undefined) return text;
  const t = target.slice(0, precision);
  const kept = fractval(text, precision - t.length);
  const keptDigits = kept === '0' && !text.includes('.') ? '' : kept;
  const fraction = plusFraction(0n, keptDigits, precision - t.length);
  const targetRatio = { n: t === '' ? 0n : BigInt(t), d: 10n ** BigInt(precision) };
  const sum: Ratio = { n: intPart(text) * fraction.d * targetRatio.d + fraction.n * targetRatio.d + targetRatio.n * fraction.d, d: fraction.d * targetRatio.d };
  return exactText(sum);
}
function unitsToDecimal(units: bigint, digits: number): string {
  const negative = units < 0n;
  const text = (negative ? -units : units).toString().padStart(digits + 1, '0');
  const out = digits === 0 ? text : `${text.slice(0, -digits)}.${text.slice(-digits)}`;
  return negative ? `-${out}` : out;
}

/**
 * The kernel float of an amount (for comparing with `Price` values; never for arithmetic).
 *
 * @example
 * ```ts
 * import { toKernelAmount, money } from '@exponentialcms/commerce';
 *
 * toKernelAmount(money(1999, 'EUR')); // 19.99
 * ```
 */
export function toKernelAmount(value: Money): number {
  return Number(toDecimal(value));
}
