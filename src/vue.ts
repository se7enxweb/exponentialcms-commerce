/**
 * @exponentialcms/commerce/vue: `useBasket`, the basket store's state as a Vue ref, loaded once.
 */

import { getCurrentScope, onScopeDispose, shallowRef, type ShallowRef } from 'vue';
import type { BasketState, BasketStore } from './store.js';

/** What {@link useBasket} returns: the state as a ref and the store. */
export interface VueBasket {
  state: Readonly<ShallowRef<BasketState>>;
  store: BasketStore;
}

/**
 * The basket of a {@link BasketStore} in a component or any effect scope; the subscription ends with the scope.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { createBasketStore, formatMoney } from '@exponentialcms/commerce';
 * import { useBasket } from '@exponentialcms/commerce/vue';
 *
 * const { state, store } = useBasket(createBasketStore({ endpoint: '/api/shop' }));
 * </script>
 * <template>
 *   <span v-if="state.basket">{{ state.basket.itemCount }} items, {{ formatMoney(state.basket.totalGross, 'en-US') }}</span>
 *   <button @click="store.addItem(57)">Add</button>
 * </template>
 * ```
 */
export function useBasket(store: BasketStore): VueBasket {
  const state = shallowRef(store.getSnapshot());
  const stop = store.subscribe(() => {
    state.value = store.getSnapshot();
  });
  if (getCurrentScope()) onScopeDispose(stop);
  if (!store.getSnapshot().loaded && !store.getSnapshot().pending) void store.load();
  return { state, store };
}
