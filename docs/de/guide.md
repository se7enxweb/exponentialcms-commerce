# @exponentialcms/commerce: Anleitung

Diese Anleitung zeigt, wie der Shop einer Exponential-Site in ein Frontend kommt: Produkte und Preise, der Warenkorb,
der Checkout, Bestellungen und Geschäftskunden. Was der Kernel bietet, das Bedrohungsmodell, der API-Vertrag des
Kernels (Abschnitt 6) und der GraphQL-Vorschlag für das, was der Vertrag nicht hat, stehen in `docs/design.md`
(englisch). Englische Fassung: [docs/guide.md](../guide.md).

## Einrichtung

```sh
npm install @exponentialcms/commerce @exponentialcms/api @exponentialcms/client
```

React und Vue sind optionale Peers, nur für `@exponentialcms/commerce/react` und `/vue`.

Der Standard-Client spricht den API-Vertrag des Kernels, das Feature-Set `commerce` von Exponential 6.0.15 oder neuer
(eine Site schaltet es mit `rest.ini [ApiOperationSettings] EnabledSetList[]=commerce` ein):

```ts
import { createCommerceClient } from '@exponentialcms/commerce';

// der eigene Client des BFF: anonyme Warenkörbe über ihr Token
const shop = createCommerceClient({ baseUrl: 'https://www.example.com', paymentHosts: ['checkout.stripe.com'] });
// der Client eines angemeldeten Benutzers: sein eigener Warenkorb, seine Bestellungen
const mine = createCommerceClient({ baseUrl: 'https://www.example.com', auth: userAuth });
```

Als wer der Client angemeldet ist, entscheidet, mit welchem Warenkorb er arbeitet: ohne Anmeldung (oder mit einem
Server-Schlüssel mit den Scopes `read` und `edit`) mit anonymen Warenkörben über ihr Token, mit dem OAuth-Token eines
Benutzers mit dessen Warenkorb. Optionen: `siteaccess`, `apiKey` (nur auf dem Server), `fetch`, `headers`,
`paymentHosts`, `maxQuantity`, `currency` (eines leeren Warenkorbs, Standard EUR) und `nodeIdOf(contentId)`.

**Produkte werden über ihren Knoten angesprochen.** `addItem({ nodeId })` und `productPrice({ nodeId })` gehen direkt.
Mit einer Content-ID (`addItem({ contentId })`, `productPrice(57)`) fragt der Client nach dem Hauptknoten, standardmäßig
mit `GET /content/{contentId}` des Kern-Vertrags; ein Frontend, das Inhalte über GraphQL liest, gibt `nodeIdOf` mit
und fragt dort (`content(id: $id) { mainLocation { id } }`).

## Welche Teile hat die Site?

Der Vertrags-Client bietet `CONTRACT_PIECES`: `prices`, `catalogue`, `basket`, `basketMerge`, `checkout`, `orders`.
Alles andere wirft `KernelPieceMissingError` (mit `piece` und der `signature` der vorgeschlagenen API):

| Teil | Was | Wo |
|---|---|---|
| `basketTerms` | Land und Währung eines Warenkorbs, ein Preis für ein anderes Land | GraphQL-Vorschlag |
| `shipping` | eine Auswahl von Versandarten (der Vertrag rechnet die Versandkosten des Shops in die Summen ein) | GraphQL-Vorschlag |
| `receipts` | `orderByReceipt`, ein Beleg-Token | GraphQL-Vorschlag |
| `companies`, `quotes` | B2B: Firmenkonten, Preislisten, Freigabe, Angebote | GraphQL-Vorschlag; **nicht im Kernel** |

Für B2B gibt es `createGraphQLCommerceClient({ client, pieces })` über einen `ExponentialClient`, gegen eine Site (oder
die Option `shop` des Mocks) mit dem Vorschlag; `detectKernelPieces(client)` liest ihr Schema.

## Fehler

Jede Ablehnung des Vertrags (ein Problem-Dokument, `application/problem+json`) kommt als `CommerceError` mit `status`,
`code` und `errors` (was an der Eingabe falsch war, nie ein Wert). `BasketGoneError` heißt: der Warenkorb selbst ist
weg (`basket_gone`, `basket_token_invalid`, `basket_token_required`); `isBasketGone(error)` erkennt das auch beim
`BASKET_NOT_FOUND` des GraphQL-Vorschlags, und `commerceErrorOf(error)` macht aus beiden einen `CommerceError`.

| Status, Code | Wann |
|---|---|
| 401 `basket_token_invalid` | ein gefälschtes Token (oder das Geheimnis der Site hat sich geändert) |
| 401 `basket_token_required` | eine Änderung am Warenkorb ohne Token |
| 404 `basket_gone` | der Warenkorb des Tokens ist abgelaufen oder ausgecheckt |
| 404 `not_found` | kein lesbares Produkt am Knoten, eine Zeile eines anderen Warenkorbs, die Bestellung eines anderen Kunden |
| 409 `checkout_running` | eine Änderung, während ein Checkout läuft |
| 409 `basket_empty`, `no_checkout` | Checkout eines leeren Warenkorbs; Bestätigen oder Abbrechen ohne laufenden Checkout |
| 401 `sign_in_required` | anonymer Checkout, wo `shop.ini AllowGuestCheckout` nicht `true` ist |
| 401 `unauthorized`, 403 `forbidden` | die Richtlinie (`shop/buy`, ein angemeldeter Benutzer) |
| 403 `insufficient_scope` | ein API-Schlüssel ohne `read` (Lesen) oder `edit` (Ändern) |
| 422 `invalid` | das Eingabeschema (`errors[]`: `/quantity: less than 1`), eine Option, die es nicht gibt |
| 429 `rate_limited` | die Limits der Site |

Dazu kommt vom Client `checkout_cancelled` (ein Workflow hat den Checkout gestoppt).

## Der Warenkorb über ein BFF

Der Warenkorb läuft über den eigenen Server. Der Browser hält das Warenkorb-Token nie: ein in die Seite eingeschleustes
Skript kann den Warenkorb nicht stehlen.

```ts
import { createCommerceClient } from '@exponentialcms/commerce';
import { createCommerceHandler, memoryBasketStore } from '@exponentialcms/commerce/server';

const baseUrl = 'https://www.example.com';
const handler = createCommerceHandler({
  commerce: createCommerceClient({ baseUrl }),
  store: memoryBasketStore(),
  userCommerce: async (request) => {
    const session = await bffAuth.clientAuth(request); // z. B. @exponentialcms/auth/server
    return session.authenticated ? createCommerceClient({ baseUrl, auth: session.auth }) : undefined;
  },
});
```

Die Routen (`GET /basket`, `POST /basket/items` mit `{ nodeId }` oder `{ contentId }`, `PATCH`/`DELETE
/basket/items/:id`, `POST /basket/merge`, `POST /checkout`, `GET /orders`) und ihre Fehlercodes stehen in der
englischen Anleitung. Das Token wird nur ersetzt, wenn die Site sagt, dass der Warenkorb selbst weg ist
(`isBasketGone`); ein `not_found` für eine Zeile oder ein Produkt lässt den Warenkorb in Ruhe. Nach einer Anmeldung
übernimmt `POST /basket/merge` den anonymen Warenkorb in den des Benutzers (im Vertrag: eine angemeldete Anfrage, die
das Token mitschickt; der Warenkorb des Tokens ist danach weg).

## Checkout und Bezahlung

`checkout` braucht die Kontodaten (Name, E-Mail, Adresse, Land) und die Summe, die der Kunde gesehen hat. Im Vertrag
sind es drei Schritte: `commerce.checkout.start` legt die vorläufige Bestellung an (der Bestätigungsschritt des Shops
rechnet Versand und Rabatte ein, nichts wird belastet); der Client vergleicht ihre Summe mit der gesehenen und bricht
bei einer Abweichung den Checkout ab und wirft `PriceChangedError` mit der neuen Summe; erst dann führt
`commerce.checkout.confirm` den Checkout des Shops aus. Ein Warenkorb hat eine vorläufige Bestellung: ein zweiter
Versuch (nach einem Timeout, ein Doppelklick) bestätigt dieselbe Bestellung, statt eine zweite anzulegen.

`payment` ist der Schritt, den das Zahlungs-Gateway der Site verlangt: eine `redirectUrl` (nur `https:`; alles andere
landet in `blockedRedirectUrl` und wird nicht verfolgt; mit `paymentHosts` nur diese Hosts) oder keine Adresse, wenn
das Gateway seine eigene Seite im Checkout zeigt. Ohne Gateway ist die Bestellung aufgegeben und `payment` ist null.
Bezahlt ist eine Bestellung erst, wenn der Anbieter es der Site meldet, von Server zu Server; die Rückkehr in das
Frontend zeigt nur die Bestätigung. Kartendaten berühren weder diese App noch Exponential. Der Vertrag hat kein
Beleg-Token (`receiptToken` ist `''`).

## Bestellungen

`shop.orders({ limit, offset })` listet die abgeschlossenen Bestellungen des angemeldeten Benutzers, `shop.order(id)`
liest eine (null, wenn der Aufrufer sie nicht lesen darf: die API antwortet 404 für die Bestellung eines anderen
Benutzers oder eine vorläufige). Der Vertrag liefert eine Bestellung ohne Kontodaten.

## Geschäftskunden (B2B)

B2B ist **nicht im Kernel**: weder der API-Vertrag noch der Kernel kennen Firmenkonten, Preislisten, Freigaben oder
Angebote. Der Vertrags-Client wirft `KernelPieceMissingError` (`companies`, `quotes`); die einzige kundenbezogene
Preisbildung des Kernels im Vertrag ist der Rabattprozentsatz der Rabattregeln (`discountPercent`,
`unitGrossDiscounted`). Der GraphQL-Client (`createGraphQLCommerceClient`) spricht den Vorschlag: `company()`,
`approveOrder()`, `requestQuote()`, `acceptQuote()`.

## Testen mit dem Mock

```ts
import { createCommerceClient } from '@exponentialcms/commerce';
import { createMockServer, mockSite } from '@exponentialcms/mock';

const mock = createMockServer({
  site: mockSite().article({ id: 100, title: 'Shirt' }),
  commerce: { products: { 100: { price: '100.00' } }, payment: { redirectUrl: 'https://pay.example.test/session' } },
});
const testShop = createCommerceClient({ baseUrl: 'https://www.example.com', fetch: mock.fetch, nodeIdOf: (id: number) => mock.store.mainNode(id)?.id ?? null });
```

Die Option `commerce` beantwortet das Feature-Set des Vertrags genau wie Exponential 6.0.15, mit seinen
Problemen; `mock.commerceOrders()` und `mock.completeCommercePayment(orderId)` (der Rückruf des Gateways) helfen bei
Prüfungen. Die Option `shop` beantwortet den GraphQL-Vorschlag mit B2B.

## Fehlersuche

- **404 für jede `commerce`-Operation**: die Site läuft mit einer Version vor Exponential 6.0.15, oder das Set ist
  nicht eingeschaltet (`rest.ini [ApiOperationSettings] EnabledSetList[]=commerce`). Bis dahin auf den klassischen Shop (`/shop/basket`) verlinken.
- **401 `sign_in_required` beim Checkout**: anonyme Käufer brauchen `shop.ini [ShopSettings] AllowGuestCheckout=true`.
- **403 `insufficient_scope`**: der API-Schlüssel des BFF braucht die Scopes `read` und `edit`; oder keinen Schlüssel
  senden (anonym).
- **Die angezeigte MwSt. weicht vom Warenkorb ab**: der Vertrag berechnet die MwSt.-Regel von `*` (oder einen festen
  MwSt.-Typ); eigene Regeln für das Land des Besuchers weichen davon ab.
