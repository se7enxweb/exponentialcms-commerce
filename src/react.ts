/**
 * @exponentialcms/commerce/react: `useBasket`, the basket store's state in a React component
 * (useSyncExternalStore), loaded once on mount.
 */

import { useEffect, useSyncExternalStore } from 'react';
import type { BasketState, BasketStore } from './store.js';

/**
 * What {@link useBasket} returns: the state and the store's actions.
 *
 * @example
 * ```ts
 * import { createBasketStore } from '@exponentialcms/commerce';
 * import { useBasket, type ReactBasket } from '@exponentialcms/commerce/react';
 *
 * const store = createBasketStore();
 * export function useItemCount(): number {
 *   const basket: ReactBasket = useBasket(store);
 *   return basket.basket?.itemCount ?? 0;
 * }
 * ```
 */
export type ReactBasket = BasketState & { store: BasketStore };

/**
 * The basket of a {@link BasketStore} in a component. Every component using the same store sees the same basket.
 *
 * @example
 * ```tsx
 * import { createBasketStore, formatMoney } from '@exponentialcms/commerce';
 * import { useBasket } from '@exponentialcms/commerce/react';
 *
 * const store = createBasketStore({ endpoint: '/api/shop' });
 *
 * export function MiniBasket() {
 *   const { basket, pending } = useBasket(store);
 *   return <span aria-busy={pending}>{basket ? `${basket.itemCount} items, ${formatMoney(basket.totalGross, 'en-US')}` : 'Empty'}</span>;
 * }
 *
 * export function BuyButton({ contentId }: { contentId: number }) {
 *   return <button onClick={() => void store.addItem(contentId)}>Add to basket</button>;
 * }
 * ```
 *
 * Without JSX or a single-file component:
 *
 * ```ts
 * import { createElement } from 'react';
 * import { createBasketStore } from '@exponentialcms/commerce';
 * import { useBasket } from '@exponentialcms/commerce/react';
 *
 * const store = createBasketStore();
 * export function ItemCount() {
 *   const { basket } = useBasket(store);
 *   return createElement('span', null, String(basket?.itemCount ?? 0));
 * }
 * ```
 */
export function useBasket(store: BasketStore): ReactBasket {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => {
    if (!store.getSnapshot().loaded && !store.getSnapshot().pending) void store.load();
  }, [store]);
  return { ...state, store };
}
