// How a React page reads the store. The store changes its objects in place, so pages follow a change count rather than
// the objects themselves. Each store update redraws only what actually differs.
import { useSyncExternalStore } from "react";
import { P, subscribe, state } from "../store.js";

let changes = 0;
const waiting = new Set<() => void>();
subscribe(() => {
  changes++;
  waiting.forEach(fn => fn());
});
const listen = (fn: () => void) => {
  waiting.add(fn);
  return () => {
    waiting.delete(fn);
  };
};

export function useStore() {
  useSyncExternalStore(listen, () => changes);
  return state;
}

export function useFilm() {
  useStore();
  return P();
}
