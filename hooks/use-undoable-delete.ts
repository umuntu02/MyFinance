"use client";

import { useCallback } from "react";

import { useUndoable } from "@/components/providers/undo-provider";
import { useFinanceStore, type ListItem, type ListKey } from "@/store/useFinanceStore";

// Delete items with an undo window: they disappear from the screen at once, the
// server deletion runs only when the undo delay ends (see UndoProvider), and
// "Undo" puts them back at their exact former position.
export function useUndoableDelete<K extends ListKey>(
  key: K,
  serverDelete: (ids: string[]) => Promise<unknown>,
) {
  const schedule = useUndoable();

  return useCallback(
    (items: ListItem<K>[], message: string) => {
      const state = useFinanceStore.getState();
      const list = state[key] as { id: string }[];
      const ids = items.map((i) => (i as { id: string }).id);
      const entries = ids
        .map((id) => ({ index: list.findIndex((x) => x.id === id) }))
        .map(({ index }) => ({ item: list[index] as ListItem<K>, index }))
        .filter((e) => e.index >= 0);
      if (entries.length === 0) return;

      state.removeItems(key, ids);
      schedule({
        message,
        commit: () => serverDelete(ids),
        undo: () => useFinanceStore.getState().reinsertItems(key, entries),
      });
    },
    [key, serverDelete, schedule],
  );
}
