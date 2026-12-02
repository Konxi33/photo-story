// src/lib/db/__tests__/fake-idb.ts
// 极小的「内存版 IndexedDB」，只实现 repository.ts 用到的那一小撮 API。
//
// 为什么不用 fake-indexeddb：项目里没有这个依赖（也不能随便加），而仓库层需要
// 验证的只是「事务边界」和「索引查询结果」这类行为，用一个可观察的假实现更直接：
//   - 事务内写的是暂存副本，tx.done 才提交 → 中途抛错时数据和真实 IDB 一样保持原样；
//   - 可以按 `failOn: 'photos.delete'` 让某个操作抛错，用来验证原子性。
//
// 没有实现的部分（范围、游标 continue、方向细节）按 repository.ts 的实际用法裁剪，
// 需要新能力时再补。

type Row = Record<string, unknown>;

const KEY_PATH: Record<string, string> = {
  projects: 'id',
  photos: 'id',
  assets: 'key',
  kv: 'key',
};

/** 索引名（= src/lib/db/schema.ts 里 IDX 的值）→ 取索引键的函数 */
const INDEX_KEY: Record<string, (row: Row) => unknown> = {
  projectId: (row) => row.projectId,
  order: (row) => row.order,
  'projectId-order': (row) => [row.projectId, row.order],
  photoId: (row) => row.photoId,
  updatedAt: (row) => row.updatedAt,
};

export interface BoundRange {
  lower: unknown;
  upper: unknown;
}

const keyOf = (store: string, row: Row): string => String(row[KEY_PATH[store]]);

const inRange = (value: unknown, range?: BoundRange): boolean => {
  if (!range) return true;
  const composite = Array.isArray(value);
  // 仓库里只会用 [projectId, -Infinity] ~ [projectId, Infinity] 这种前缀范围
  if (composite) {
    const [pid, order] = value as [unknown, number];
    const [lo, hi] = [range.lower, range.upper] as [unknown[], unknown[]];
    if (pid !== lo[0]) return false;
    return order >= (lo[1] as number) && order <= (hi[1] as number);
  }
  return true;
};

export class FakeTransaction {
  private readonly staged = new Map<string, Map<string, Row>>();
  readonly done: Promise<void>;

  private settleDone!: () => void;
  private settleFail!: (error: unknown) => void;
  private finished = false;
  /** 还在飞的读写操作数；归零后下一轮事件循环提交（模仿 IDB 的自动提交） */
  private pending = 0;
  private error: unknown = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** readwrite 事务排队；真实 IDB 会串行化写事务，否则并发读改写会互相覆盖 */
  readonly ready: Promise<void>;
  private release: () => void = () => undefined;

  constructor(
    private readonly db: FakeDb,
    private readonly names: string[],
    mode: string,
    private readonly failOn?: string,
  ) {
    this.done = new Promise<void>((resolve, reject) => {
      this.settleDone = resolve;
      this.settleFail = reject;
    });
    // 没人 await 的情况下也别留下 unhandled rejection
    void this.done.catch(() => undefined);

    // 等前一个写事务结束再取快照，模拟 IDB 的串行化（否则两个 nextOrder 读到同一个计数器）。
    // 注意：objectStore() 可能在 ready 之前就被调用，所以先放空 Map，ready 后原地填快照。
    this.ready = (async () => {
      if (mode === 'readwrite') this.release = await db.acquireWrite();
      for (const name of names) {
        const target = this.staged.get(name) ?? new Map<string, Row>();
        this.staged.set(name, target);
        target.clear();
        for (const [key, row] of db.store(name)) target.set(key, row);
      }
    })();
  }

  get store(): FakeObjectStore {
    const first = this.names[0];
    if (!first) throw new Error('事务里没有 store');
    return this.objectStore(first);
  }

  objectStore(name: string): FakeObjectStore {
    let data = this.staged.get(name);
    if (!data) {
      if (!this.names.includes(name)) throw new Error(`store ${name} 不在事务范围内`);
      // ready 之前先占位，真正的快照在 ready 之后原地填进来
      data = new Map<string, Row>();
      this.staged.set(name, data);
    }
    return new FakeObjectStore(this, name, data);
  }

  /** 供 FakeObjectStore 调用：操作是否应当抛错 */
  shouldFail(op: string): boolean {
    return this.failOn === op;
  }

  beginOp(): void {
    this.pending += 1;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  endOp(): void {
    this.pending = Math.max(0, this.pending - 1);
    if (this.pending === 0) this.scheduleSettle();
  }

  /** 操作抛错 = 事务中止（真实 IDB 里未被 catch 的请求错误会 abort 整个事务） */
  failOp(error: unknown): void {
    if (this.error === null) this.error = error;
  }

  private scheduleSettle(): void {
    if (this.finished || this.timer) return;
    // 放到下一轮宏任务：仓库是 await 一串操作后再 await tx.done，
    // 微任务里提交会赶在它发下一个操作之前，写就落到已丢弃的暂存副本上了。
    this.timer = setTimeout(() => {
      this.timer = null;
      this.settle();
    }, 0);
  }

  private settle(): void {
    if (this.finished) return;
    this.finished = true;
    if (this.error !== null) {
      this.release();
      this.settleFail(this.error);
      return;
    }
    for (const [name, rows] of this.staged) {
      this.db.replaceStore(name, rows);
    }
    this.release();
    this.settleDone();
  }
}

/** 按索引筛行：等值查询或 [projectId, ±Infinity] 前缀范围 */
export function rowsOfIndex(
  data: Map<string, Row>,
  indexName: string,
  query?: unknown,
): Row[] {
  const keyOfRow = INDEX_KEY[indexName];
  if (!keyOfRow) throw new Error(`fake-idb: 未知索引 ${indexName}`);
  return [...data.values()].filter((row) => {
    const value = keyOfRow(row);
    if (Array.isArray(value)) return inRange(value, query as BoundRange);
    if (Array.isArray(query)) {
      // [projectId, -Infinity] ~ [projectId, Infinity] 的等值前缀
      return value === (query as unknown[])[0];
    }
    return value === query;
  });
}

export class FakeObjectStore {
  constructor(
    private readonly tx: FakeTransaction,
    private readonly name: string,
    private readonly data: Map<string, Row>,
  ) {}

  private guard(op: string): void {
    if (this.tx.shouldFail(op)) throw new Error(`fake-idb: ${op} 失败`);
  }

  /** 每个操作都登记在飞状态，让事务在最后一个操作之后自动提交 */
  private async op<T>(opName: string, fn: () => T | Promise<T>): Promise<T> {
    await this.tx.ready;
    this.tx.beginOp();
    try {
      this.guard(opName);
      return await fn();
    } catch (error) {
      this.tx.failOp(error);
      throw error;
    } finally {
      this.tx.endOp();
    }
  }

  async get(key: string): Promise<Row | undefined> {
    return this.op(`${this.name}.get`, () => {
      const row = this.data.get(String(key));
      return row ? { ...row } : undefined;
    });
  }

  async put(value: Row): Promise<string> {
    return this.op(`${this.name}.put`, () => {
      const key = keyOf(this.name, value);
      this.data.set(key, { ...value });
      return key;
    });
  }

  async delete(key: string): Promise<void> {
    await this.op(`${this.name}.delete`, () => {
      this.data.delete(String(key));
    });
  }

  async getAll(): Promise<Row[]> {
    return this.op(`${this.name}.getAll`, () =>
      [...this.data.values()].map((row) => ({ ...row })),
    );
  }

  async getAllKeys(): Promise<string[]> {
    return this.op(`${this.name}.getAllKeys`, () => [...this.data.keys()]);
  }

  /** 仓库里只按「等值」或「[projectId, ±Infinity] 范围」查索引 */
  async getAllFromIndex(indexName: string, query?: unknown): Promise<Row[]> {
    return this.op(`${this.name}.getAllFromIndex`, () => this.rowsOfIndex(indexName, query));
  }

  index(name: string): {
    getAll: (query?: unknown) => Promise<Row[]>;
    getAllKeys: (query?: unknown) => Promise<string[]>;
    openCursor: (range?: BoundRange, direction?: string) => Promise<{ value: Row } | null>;
  } {
    return {
      getAll: async (query?: unknown) =>
        this.op(`${this.name}.index.getAll`, () => this.rowsOfIndex(name, query)),
      getAllKeys: async (query?: unknown) =>
        this.op(`${this.name}.index.getAllKeys`, () =>
          this.rowsOfIndex(name, query).map((row) => keyOf(this.name, row)),
        ),
      openCursor: async (range?: BoundRange, direction?: string) =>
        this.op(`${this.name}.index.openCursor`, () => {
          const rows = this.rowsOfIndex(name, range);
          rows.sort((a, b) => indexKey(name, a) - indexKey(name, b));
          // 仓库只取 prev 的第一条（最大 order），不 continue
          const row = direction === 'prev' ? rows[rows.length - 1] : rows[0];
          return row ? { value: row } : null;
        }),
    };
  }

  private rowsOfIndex(name: string, query?: unknown): Row[] {
    return rowsOfIndex(this.data, name, query);
  }
}

/** photosByProjectOrder 的比较键：同项目内按 order；order 相同时用 createdAt 兜底 */
const indexKey = (name: string, row: Row): number => {
  if (name === 'projectId-order') {
    const order = Number(row.order ?? 0);
    const createdAt = Number(row.createdAt ?? 0);
    return order * 1e9 + (createdAt % 1e9);
  }
  return Number(row.updatedAt ?? 0);
};

export class FakeDb {
  private readonly stores = new Map<string, Map<string, Row>>();
  readonly transactions: { names: string[]; mode: string }[] = [];
  failOn?: string;

  store(name: string): Map<string, Row> {
    let map = this.stores.get(name);
    if (!map) {
      map = new Map();
      this.stores.set(name, map);
    }
    return map;
  }

  replaceStore(name: string, rows: Map<string, Row>): void {
    this.stores.set(name, new Map(rows));
  }

  transaction(names: string | string[], mode = 'readonly'): FakeTransaction {
    const list = Array.isArray(names) ? names : [names];
    this.transactions.push({ names: list, mode });
    return new FakeTransaction(this, list, mode, this.failOn);
  }

  /** 写事务排队：返回的 release 在事务结束后调用。真实 IDB 对同一批 store 的写事务也是串行的 */
  private writeChain: Promise<void> = Promise.resolve();

  acquireWrite(): Promise<() => void> {
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.writeChain;
    this.writeChain = prev.then(() => done);
    return prev.then(() => release);
  }

  /** 测试用：直接塞一条记录（绕过事务）。传领域对象（Photo/Project）也可以 */
  seed(name: string, row: object): void {
    const record = row as Row;
    this.store(name).set(keyOf(name, record), { ...record });
  }

  /** 测试用：直接读一条记录 */
  peek(name: string, key: string): Row | undefined {
    const row = this.store(name).get(key);
    return row ? { ...row } : undefined;
  }

  /** 测试用：某个 store 的全部记录 */
  rows(name: string): Row[] {
    return [...this.store(name).values()];
  }

  objectStoreNames = { contains: (name: string): boolean => Boolean(KEY_PATH[name]) };

  // ---- 事务外语法糖（与 idb 的 db.get/put/getAll/getAllFromIndex 等价）----

  async get(name: string, key: string): Promise<Row | undefined> {
    const row = this.store(name).get(String(key));
    return row ? { ...row } : undefined;
  }

  async getAll(name: string): Promise<Row[]> {
    return this.rows(name);
  }

  async put(name: string, value: Row): Promise<string> {
    const key = keyOf(name, value);
    this.store(name).set(key, { ...value });
    return key;
  }

  async delete(name: string, key: string): Promise<void> {
    this.store(name).delete(String(key));
  }

  async getAllFromIndex(name: string, index: string, query?: unknown): Promise<Row[]> {
    return rowsOfIndex(this.store(name), index, query);
  }

  close(): void {
    /* 假实现无需释放 */
  }
}
