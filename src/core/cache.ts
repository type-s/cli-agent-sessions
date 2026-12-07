interface CacheEntry<T> {
  mtimeMs: number;
  size: number;
  value: Promise<T>;
}

/** 以文件 mtime + size 为键的内存缓存，重复扫描时避免反复读盘。 */
export class FileCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();

  get(
    key: string,
    stat: { mtimeMs: number; size: number },
    load: () => Promise<T>
  ): Promise<T> {
    const cached = this.entries.get(key);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.value;
    }
    const value = load().catch((error) => {
      this.entries.delete(key);
      throw error;
    });
    this.entries.set(key, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      value,
    });
    return value;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  prune(validKeys: Set<string>): void {
    for (const key of this.entries.keys()) {
      if (!validKeys.has(key)) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
