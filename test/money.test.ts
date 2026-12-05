import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addMoney,
  chooseVatRule,
  cleanFloat,
  compareMoney,
  currencyDigits,
  equalsMoney,
  formatMoney,
  kernelRound,
  lineTotal,
  money,
  multiPriceCurrencies,
  multiplyMoney,
  parseDecimal,
  parseMoney,
  priceForCountry,
  priceWithOptions,
  priceWithVat,
  readMultiPrice,
  readPrice,
  roundRatio,
  subtractMoney,
  sumMoney,
  toDecimal,
  toKernelAmount,
  totals,
  vatForCountry,
  vatLines,
} from '../src/index.js';

test('money: currency digits, construction and refusals', () => {
  assert.equal(currencyDigits('EUR'), 2);
  assert.equal(currencyDigits('JPY'), 0);
  assert.equal(currencyDigits('KWD'), 3);
  assert.throws(() => currencyDigits('eur'), TypeError);
  assert.throws(() => currencyDigits('EURO'), TypeError);
  assert.deepEqual(money(1999, 'EUR'), { currency: 'EUR', minor: 1999, fractionDigits: 2 });
  assert.equal(Object.is(money(-0, 'EUR').minor, 0), true);
  assert.throws(() => money(1.5, 'EUR'), RangeError);
  assert.throws(() => money(2 ** 60, 'EUR'), RangeError);
  assert.throws(() => money(1, 'EUR', 9), RangeError);
});

test('money: parsing decimals and kernel floats exactly', () => {
  assert.deepEqual(parseDecimal('7.7'), { n: 77n, d: 10n });
  assert.deepEqual(parseDecimal('-0.50'), { n: -50n, d: 100n });
  assert.throws(() => parseDecimal('1e5'), TypeError);
  assert.throws(() => parseDecimal('1,5'), TypeError);
  assert.equal(cleanFloat(0.1 + 0.2), '0.3');
  assert.equal(cleanFloat(19.989999999999998), '19.99');
  assert.equal(cleanFloat(1e-7), '0.0000001');
  assert.equal(cleanFloat(-2.5), '-2.5');
  assert.throws(() => cleanFloat(Number.NaN), RangeError);
  assert.equal(parseMoney(19.989999999999998, 'EUR').minor, 1999);
  assert.equal(parseMoney('19.99', 'EUR').minor, 1999);
  assert.equal(parseMoney('1.005', 'EUR').minor, 101);
  assert.equal(parseMoney('-1.005', 'EUR').minor, -101);
  assert.equal(parseMoney('1.009', 'EUR', { type: 'floor' }).minor, 100);
  assert.equal(parseMoney('1.001', 'EUR', { type: 'ceil' }).minor, 101);
  assert.equal(parseMoney('-1.001', 'EUR', { type: 'ceil' }).minor, -100);
  assert.deepEqual(parseMoney('1000', 'JPY'), { currency: 'JPY', minor: 1000, fractionDigits: 0 });
  assert.equal(roundRatio({ n: 25n, d: 10n }, 0), 3n);
  assert.equal(roundRatio({ n: -25n, d: 10n }, 0), -3n);
});

test('money: decimal text, arithmetic and comparison', () => {
  const a = money(1999, 'EUR');
  assert.equal(toDecimal(a), '19.99');
  assert.equal(toDecimal(money(-50, 'EUR')), '-0.50');
  assert.equal(toDecimal(money(5, 'EUR')), '0.05');
  assert.equal(toDecimal(money(1000, 'JPY')), '1000');
  assert.equal(toKernelAmount(a), 19.99);
  assert.equal(addMoney(a, money(1, 'EUR')).minor, 2000);
  assert.equal(subtractMoney(a, money(1999, 'EUR')).minor, 0);
  assert.throws(() => addMoney(a, money(1, 'USD')), TypeError);
  assert.equal(sumMoney([], 'EUR').minor, 0);
  assert.equal(sumMoney([a, a], 'EUR').minor, 3998);
  assert.equal(multiplyMoney(a, 3).minor, 5997);
  assert.equal(multiplyMoney(money(1000, 'EUR'), '1.077').minor, 1077);
  assert.equal(multiplyMoney(money(1, 'EUR'), '0.5').minor, 1);
  assert.equal(multiplyMoney(money(1, 'EUR'), '0.5', 'floor').minor, 0);
  assert.equal(compareMoney(money(1, 'EUR'), money(2, 'EUR')), -1);
  assert.equal(compareMoney(money(2, 'EUR'), money(2, 'EUR')), 0);
  assert.equal(equalsMoney(money(2, 'EUR'), money(2, 'USD')), false);
});

test('money: formatting with Intl', () => {
  assert.equal(formatMoney(money(123456, 'EUR'), 'de-DE').replace(/\s/g, ' '), '1.234,56 €');
  assert.equal(formatMoney(money(1999, 'USD'), 'en-US'), '$19.99');
  assert.equal(formatMoney(money(1000, 'JPY'), 'en-US'), '¥1,000');
});

test('money: kernelRound follows eZPHPMath (round, ceil, floor, none, target)', () => {
  assert.equal(kernelRound('89.468543', { type: 'round', precision: 2 }), '89.47');
  assert.equal(kernelRound('89.468543', { type: 'round', precision: 2, target: 5 }), '89.45');
  assert.equal(kernelRound('89.468543', { type: 'round', precision: 2, target: 99 }), '89.99');
  assert.equal(kernelRound('89.461', { type: 'ceil', precision: 2 }), '89.47');
  assert.equal(kernelRound('89.469', { type: 'floor', precision: 2 }), '89.46');
  assert.equal(kernelRound('-89.461', { type: 'ceil', precision: 2 }), '-89.46');
  assert.equal(kernelRound('-89.461', { type: 'floor', precision: 2 }), '-89.47');
  assert.equal(kernelRound('2.5', { type: 'round', precision: 0 }), '3');
  assert.equal(kernelRound('89.468543', { type: 'none' }), '89.468543');
  assert.equal(kernelRound('89.468543', { type: 'round', precision: 2, target: false }), '89.47');
  // the kernel keeps the sign of the integer part and adds the target: -89 + 0.45
  assert.equal(kernelRound('-89.47', { type: 'round', precision: 2, target: 5 }), '-88.55');
  assert.throws(() => kernelRound('1', { precision: 20 }), RangeError);
});

test('vat: gross, net and discounts like eZSimplePrice', () => {
  const ex = priceWithVat(parseMoney('100', 'EUR'), { vatPercent: 19, vatIncluded: false, discountPercent: 10 });
  assert.deepEqual([ex.net.minor, ex.gross.minor, ex.vat.minor, ex.netDiscounted.minor, ex.grossDiscounted.minor], [10000, 11900, 1900, 9000, 10710]);
  const inc = priceWithVat(parseMoney('119', 'EUR'), { vatPercent: 19, vatIncluded: true });
  assert.deepEqual([inc.net.minor, inc.gross.minor], [10000, 11900]);
  // unknown VAT (-1) is computed as 0
  const unknown = priceWithVat(parseMoney('10', 'EUR'), { vatPercent: -1, vatIncluded: false });
  assert.equal(unknown.gross.minor, 1000);
  assert.equal(unknown.vatPercent, 0);
  assert.equal(priceWithVat(parseMoney('10', 'EUR'), { vatPercent: 7.7, vatIncluded: false }).gross.minor, 1077);
  assert.throws(() => priceWithVat(parseMoney('10', 'EUR'), { vatPercent: 101, vatIncluded: false }), RangeError);
  assert.throws(() => priceWithVat(parseMoney('10', 'EUR'), { vatPercent: Number.NaN, vatIncluded: false }), RangeError);
});

test('vat: line totals rounded once, VAT lines and totals with shipping', () => {
  const line = lineTotal(parseMoney('19.99', 'EUR'), 3, { vatPercent: 19, vatIncluded: true });
  assert.deepEqual([line.gross.minor, line.net.minor, line.vat.minor], [5997, 5039, 958]);
  // three units of 0.335 net at 19 % (three digits): 1.19595 is rounded once, to 1.196
  const small = lineTotal(parseMoney('0.335', 'EUR', { fractionDigits: 3 }), 3, { vatPercent: 19, vatIncluded: false });
  assert.equal(small.gross.minor, 1196);
  assert.throws(() => lineTotal(money(1, 'EUR'), -1, { vatPercent: 0, vatIncluded: false }), RangeError);
  const seven = lineTotal(parseMoney('10', 'EUR'), 1, { vatPercent: 7, vatIncluded: false, discountPercent: 10 });
  assert.equal(seven.gross.minor, 963);
  const lines = vatLines([line, seven, line]);
  assert.deepEqual(lines.map((l) => [l.percent, l.gross.minor]), [[7, 963], [19, 11994]]);
  const t = totals([line, seven], 'EUR', { net: parseMoney('4.90', 'EUR'), gross: parseMoney('5.83', 'EUR'), vatPercent: 19 });
  assert.equal(t.subtotalGross.minor, 5997 + 963);
  assert.equal(t.totalGross.minor, 5997 + 963 + 583);
  assert.equal(t.totalVat.minor, t.totalGross.minor - t.totalNet.minor);
  assert.equal(t.vat.length, 2);
  assert.equal(totals([], 'EUR').totalGross.minor, 0);
});

test('vat: the rule choice of eZDefaultVATHandler', () => {
  const rules = [
    { country: '*', vatPercent: 19, vatName: 'Standard' },
    { country: 'AT', vatPercent: 20 },
    { country: 'DE', categories: [2], vatPercent: 7 },
    { country: '*', categories: [3], vatPercent: 0 },
    { country: 'AT', vatPercent: 99 },
  ];
  assert.equal(vatForCountry(rules, 'AT'), 20);
  assert.equal(vatForCountry(rules, 'DE', 2), 7);
  assert.equal(vatForCountry(rules, 'DE'), 19);
  assert.equal(vatForCountry(rules, 'FR', 3), 0);
  assert.equal(vatForCountry(rules, null), 19);
  assert.equal(chooseVatRule(rules, 'FR')?.vatName, 'Standard');
  assert.equal(vatForCountry([{ country: 'DE', vatPercent: 19 }], 'FR'), 0);
  assert.equal(chooseVatRule([], 'DE'), undefined);
});

test('price: ezprice, ezmultiprice and options', () => {
  const info = readPrice({ price: 119, incVat: 119, exVat: 100, vatPercent: 19 }, 'EUR');
  assert.equal(info?.vatIncluded, true);
  assert.deepEqual([info?.net.minor, info?.gross.minor], [10000, 11900]);
  const ex = readPrice({ price: 100, incVat: 119, exVat: 100, vatPercent: 19 }, 'EUR');
  assert.equal(ex?.vatIncluded, false);
  assert.equal(readPrice({ price: 10, incVat: 10, exVat: 10, vatPercent: -1 }, 'EUR')?.vatPercent, 0);
  assert.equal(readPrice({ price: null, incVat: null, exVat: null, vatPercent: null }, 'EUR'), undefined);
  assert.equal(readPrice(null, 'EUR'), undefined);
  const at = priceForCountry({ price: 100, incVat: 119, exVat: 100, vatPercent: 19 }, 'EUR', { rules: [{ country: '*', vatPercent: 19 }, { country: 'AT', vatPercent: 20 }], country: 'AT' });
  assert.equal(at?.gross.minor, 12000);
  assert.equal(priceForCountry(null, 'EUR', { rules: [], country: 'AT' }), undefined);
  const multi = [
    { currency: 'EUR', value: 19.9, type: 2 },
    { currency: 'EUR', value: 18.5, type: 1 },
    { currency: 'USD', value: 21.5, type: 2 },
    { currency: 'CHF', value: null, type: 1 },
  ];
  assert.equal(readMultiPrice(multi, 'EUR')?.minor, 1850);
  assert.equal(readMultiPrice(multi, 'USD')?.minor, 2150);
  assert.equal(readMultiPrice(multi, 'CHF'), undefined);
  assert.equal(readMultiPrice(null, 'EUR'), undefined);
  assert.deepEqual(multiPriceCurrencies(multi), ['EUR', 'USD']);
  const base = parseMoney('10', 'EUR');
  const options = [{ id: 1, value: 'Small', additionalPrice: 0 }, { id: 2, value: 'Large', additionalPrice: 1.5 }, { id: 3, additionalPrice: null }];
  assert.equal(priceWithOptions(base, options, [2]).minor, 1150);
  assert.equal(priceWithOptions(base, options, [3, 9]).minor, 1000);
});

test('money: kernelRound step by step like eZPHPMath (ceil and floor lower the precision to the fraction digits)', () => {
  const table: [string | number, 'round' | 'ceil' | 'floor', number, number | false, string][] = [
    // value, type, precision, target, kernel result
    ['89.4', 'ceil', 2, 5, '89.5'],
    ['89.4', 'floor', 2, 5, '89.5'],
    ['89.4', 'round', 2, 5, '89.45'],
    ['89', 'ceil', 2, 99, '89.9'],
    ['89', 'floor', 2, 99, '89.9'],
    ['89.461', 'ceil', 2, false, '89.47'],
    ['89.469', 'floor', 2, false, '89.46'],
    ['89.468543', 'ceil', 2, 5, '89.45'],
    ['89.468543', 'floor', 2, 99, '89.99'],
    ['0.999', 'ceil', 2, false, '1'],
    ['-89.461', 'ceil', 2, false, '-89.46'],
    ['-89.461', 'floor', 2, false, '-89.47'],
    ['-89.4', 'ceil', 2, 5, '-89.5'],
    ['89.40', 'ceil', 2, 5, '89.5'],
    [89.4, 'ceil', 2, 5, '89.5'],
    ['1.23456', 'ceil', 3, 5, '1.235'],
  ];
  for (const [value, type, precision, target, expected] of table) {
    assert.equal(kernelRound(value, { type, precision, target }), expected, `${type}(${value}, ${precision}, ${String(target)})`);
  }
});

test('vat: kernelOrderRounding rounds order lines to two digits for every currency', () => {
  const yen = parseMoney('333', 'JPY');
  const own = lineTotal(yen, 1, { vatPercent: 10, vatIncluded: false });
  assert.deepEqual([own.gross.minor, own.gross.fractionDigits], [366, 0]);
  const kernel = lineTotal(yen, 1, { vatPercent: 10, vatIncluded: false, kernelOrderRounding: true });
  assert.deepEqual([kernel.gross.minor, kernel.gross.fractionDigits, toDecimal(kernel.gross)], [36630, 2, '366.30']);
  const euro = lineTotal(parseMoney('19.99', 'EUR'), 3, { vatPercent: 19, vatIncluded: true, kernelOrderRounding: true });
  assert.equal(euro.gross.minor, 5997);
});

test('money: formatMoney formats the exact decimal, not a float', () => {
  assert.equal(formatMoney(money(9007199254740991, 'EUR'), 'en-US'), '€90,071,992,547,409.91');
});
