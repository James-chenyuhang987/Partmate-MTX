/**
 * 本地录音库 —— 「个人项目」页的数据源。
 *
 * 隐私边界（与 main.ts 的录音提交是两件事）：这里存的录音**只在这台设备的
 * 浏览器里**，从不上传。要给指挥听，仍然得在复盘页显式点「提交给指挥」。
 * 所以清空/删除必须是用户随手就能做到的一步操作。
 *
 * 用 IndexedDB 而不是 localStorage：录音是 Blob，localStorage 只能存字符串
 * （转 base64 会涨 33% 且有 5MB 硬上限，一遍跟唱就撑爆）。
 *
 * 浏览器不支持 / 隐私模式禁用 IDB 时，本模块的每个函数都会 reject，
 * 调用方一律降级成"本机存不了录音"的提示——主训练流程不受影响。
 */

/** 一遍跟唱的元数据（列表渲染只读它，不碰 Blob） */
export interface TakeMeta {
  id: string;
  /** 归属用户（登录名）：换个人登录只看得到自己的 */
  member: string;
  piece: string;
  part: string;
  /** 引导档：full / weak / none */
  guideLevel: string;
  durationS: number;
  size: number;
  mime: string;
  /** 录制完成时刻（Date.now()） */
  at: number;
  /** 这一遍的音准命中率；本遍没出复盘（唱太短/证据不足）时为 null */
  within50Pct: number | null;
}

interface TakeRow extends TakeMeta {
  blob: Blob;
}

const DB_NAME = 'partmate';
const DB_VERSION = 1;
const STORE = 'takes';

/** 每人最多留几遍（超了删最旧的）。够回听一两周的练习。 */
export const MAX_TAKES = 60;
/** 每人最多占多少字节（opus 约 1MB/分钟，400MB ≈ 6 小时） */
export const MAX_TOTAL_BYTES = 400 * 1024 * 1024;

/**
 * 按"条数 + 总字节"两道闸门算出该删哪些（最旧的先删）。
 *
 * 抽成纯函数是因为配额裁剪最容易写反（删成了最新的那几遍）——这里单测覆盖，
 * IndexedDB 那一层只负责照着删。
 *
 * @param list 任意顺序的元数据
 * @returns 应当删除的 id（保留下来的一定是最新的那批）
 */
export function pruneForQuota(
  list: TakeMeta[],
  maxCount = MAX_TAKES,
  maxBytes = MAX_TOTAL_BYTES,
): string[] {
  const newestFirst = [...list].sort((a, b) => b.at - a.at);
  const drop: string[] = [];
  let bytes = 0;
  newestFirst.forEach((t, i) => {
    bytes += t.size;
    // 第一条无论多大都留着——刚唱完就被自己的配额删掉最费解
    if (i > 0 && (i >= maxCount || bytes > maxBytes)) drop.push(t.id);
  });
  return drop;
}

/** 字节数的人话（列表与统计卡共用）。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 秒数 → m:ss（时长显示）。 */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 汇总统计（个人项目页顶部三张卡）。 */
export interface TakeStats {
  count: number;
  totalBytes: number;
  totalSeconds: number;
  /** 有命中率的那些遍的平均值；一遍都没有则 null */
  avgWithin50Pct: number | null;
  /** 最近一次录音时刻；无录音则 null */
  lastAt: number | null;
}

export function summarizeTakes(list: TakeMeta[]): TakeStats {
  const scored = list.filter((t) => t.within50Pct !== null);
  return {
    count: list.length,
    totalBytes: list.reduce((s, t) => s + t.size, 0),
    totalSeconds: list.reduce((s, t) => s + t.durationS, 0),
    avgWithin50Pct: scored.length > 0
      ? scored.reduce((s, t) => s + (t.within50Pct as number), 0) / scored.length
      : null,
    lastAt: list.length > 0 ? Math.max(...list.map((t) => t.at)) : null,
  };
}

// ── IndexedDB 薄封装 ─────────────────────────────────────────────────────────

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('这个浏览器不支持本地录音存储'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('member', 'member');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('打不开本地录音库'));
  });
  // 打开失败不缓存失败态：换个环境（退出隐私模式）刷新即可重试
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

function runTx<T>(
  mode: IDBTransactionMode,
  body: (store: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    let result: T;
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error ?? new Error('本地录音库读写失败'));
    tx.onabort = () => reject(tx.error ?? new Error('本地录音库读写中断'));
    body(tx.objectStore(STORE), (value) => { result = value; });
  }));
}

/** 列出某人的全部录音元数据（按时间倒序，新的在前）。 */
export async function listTakes(member: string): Promise<TakeMeta[]> {
  const rows = await runTx<TakeRow[]>('readonly', (store, done) => {
    const req = store.getAll();
    req.onsuccess = () => done((req.result ?? []) as TakeRow[]);
  });
  return rows
    .filter((r) => r.member === member)
    .map(({ blob: _blob, ...meta }) => meta)
    .sort((a, b) => b.at - a.at);
}

/** 取一条录音的音频数据（播放/下载时才读，列表不预载）。 */
export async function loadTakeBlob(id: string): Promise<Blob | null> {
  const row = await runTx<TakeRow | undefined>('readonly', (store, done) => {
    const req = store.get(id);
    req.onsuccess = () => done(req.result as TakeRow | undefined);
  });
  return row?.blob ?? null;
}

export async function deleteTake(id: string): Promise<void> {
  await runTx<void>('readwrite', (store) => { store.delete(id); });
}

/** 清空某人的全部录音（其他用户的不动）。 */
export async function clearTakes(member: string): Promise<void> {
  const list = await listTakes(member);
  await runTx<void>('readwrite', (store) => {
    for (const t of list) store.delete(t.id);
  });
}

/**
 * 存一遍跟唱，并顺手做配额裁剪。
 * @returns 落库后的元数据
 */
export async function saveTake(meta: Omit<TakeMeta, 'id'>, blob: Blob): Promise<TakeMeta> {
  const id = `${meta.at}-${Math.random().toString(36).slice(2, 8)}`;
  const row: TakeRow = { ...meta, id, blob };
  await runTx<void>('readwrite', (store) => { store.put(row); });
  const drop = pruneForQuota(await listTakes(meta.member));
  if (drop.length > 0) {
    await runTx<void>('readwrite', (store) => {
      for (const dropId of drop) store.delete(dropId);
    });
  }
  const { blob: _blob, ...saved } = row;
  return saved;
}
