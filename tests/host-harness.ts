import vm from "node:vm";
export async function hostInstance(bundle: string, settings = {}, size = { width: 280, height: 136 }, options: { storage?: Record<string, string>; time?: number } = {}) {
  const nodes = new Map<number, any>([[0, { tag: "root", children: [] }]]);
  const timers = new Map<number, number>();
  const recurring = new Set<number>();
  const errors: string[] = [];
  let time = options.time ?? new Date(2026, 11, 10, 23, 59, 30).getTime();
  const storage = { ...options.storage };
  class LocalDate extends Date {
    constructor(...args: any[]) {
      if (args.length <= 1) super(args.length ? args[0] : time);
      else super(args[0], args[1], args[2] ?? 1, args[3] ?? 0, args[4] ?? 0, args[5] ?? 0, args[6] ?? 0);
    }
    static now() { return time; }
  }
  let batches = 0;
  const context = vm.createContext({ Date: LocalDate, __vitrine: {
    info: '{}', settings: () => JSON.stringify(settings), storage: () => JSON.stringify(storage),
    storageSet: (key: string, value: string) => { storage[key] = value; },
    size: () => JSON.stringify(size), appearance: () => '{"dark":false}',
    setTimer: (id: number, ms: number, repeat = false) => {
      timers.set(id, ms);
      if (repeat) recurring.add(id); else recurring.delete(id);
    },
    clearTimer: (id: number) => { recurring.delete(id); timers.delete(id); },
    log: (level: string, text: string) => { if (level === "error") errors.push(text); },
    ops: (raw: string) => {
      batches++;
      for (const [op, id, a, b] of JSON.parse(raw)) {
        if (op === 0) nodes.set(id, { id, tag: a, children: [], props: {} });
        if (op === 1) nodes.get(id).props[a] = b;
        if (op === 2) nodes.get(id).text = a;
        if (op === 3) {
          for (const node of nodes.values()) node.children = node.children.filter((child: number) => child !== a);
          const siblings = nodes.get(id).children;
          const index = siblings.indexOf(b);
          siblings.splice(index < 0 ? siblings.length : index, 0, a);
        }
        if (op === 4) nodes.get(id).children = nodes.get(id).children.filter((child: number) => child !== a);
        if (op === 5) nodes.delete(id);
      }
    },
  } });
  vm.runInContext(bundle, context);
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
  await flush();
  const visible = () => {
    const result: any[] = [];
    const walk = (id: number) => { const n = nodes.get(id); result.push(n); for (const child of n.children) walk(child); };
    walk(0); return result;
  };
  return {
    targets: () => visible().filter(n => n.props?.onClick && n.props?.["data-duty-id"]).map(n => n.props["data-duty-id"]),
    shortcutTargets: () => visible().filter(n => n.props?.onClick && n.props?.["data-shortcut-id"]).map(n => n.props["data-shortcut-id"]),
    pageControls: () => visible().filter(n => n.props?.onClick && !n.props?.["data-shortcut-id"]).map(n => n.id),
    styles: () => visible().map(n => n.props?.style).filter(Boolean),
    text: () => visible().map(n => n.text ?? '').join(''),
    circles: () => visible().filter(n => n.tag === 'circle'),
    background: () => visible().find(n => n.props?.style?.background)?.props.style.background,
    timers, errors, storage, batches: () => batches,
    event: async (type: string, value: unknown) => { context.__vitrine_event(type, JSON.stringify(value)); await flush(); },
    tick: async (next: number) => {
      time = next; const id = timers.keys().next().value!; if (!recurring.has(id)) timers.delete(id);
      context.__vitrine_event('timer', JSON.stringify(id)); await flush();
    },
  };
}
