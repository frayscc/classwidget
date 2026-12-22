import { createEffect, createSignal, onCleanup } from "solid-js";

// No timer for a single screen. Replacement content always starts at page one.
export function usePage<T>(pages: () => T[], delay = 12000) {
  const [index, setIndex] = createSignal(0);
  createEffect(() => {
    const count = pages().length;
    setIndex(0);
    if (count <= 1) return;
    let timer: ReturnType<typeof setTimeout>;
    const advance = () => {
      setIndex(i => (i + 1) % count);
      timer = setTimeout(advance, delay);
    };
    timer = setTimeout(advance, delay);
    onCleanup(() => clearTimeout(timer));
  });
  return {
    current: () => pages()[index()] ?? pages()[0],
    indicator: () => pages().length > 1 ? (index() + 1) + "/" + pages().length : "",
  };
}
