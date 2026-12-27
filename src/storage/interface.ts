import type { TableMap, TableName } from './types';

export interface StorageTransaction {
  get<T extends TableName>(table: T, key: string): Promise<TableMap[T] | null>;
  put<T extends TableName>(table: T, record: TableMap[T]): Promise<void>;
  delete<T extends TableName>(table: T, key: string): Promise<void>;
  getAll<T extends TableName>(table: T, accountId?: string): Promise<TableMap[T][]>;
  query<T extends TableName>(
    table: T,
    predicate: (record: TableMap[T]) => boolean,
    accountId?: string,
  ): Promise<TableMap[T][]>;
}

export interface StorageAdapter {
  readonly kind: 'sqlite' | 'indexeddb';
  init(): Promise<void>;
  close(): Promise<void>;
  transaction<R>(fn: (tx: StorageTransaction) => Promise<R>): Promise<R>;
  get<T extends TableName>(table: T, key: string): Promise<TableMap[T] | null>;
  put<T extends TableName>(table: T, record: TableMap[T]): Promise<void>;
  bulkPut<T extends TableName>(table: T, records: TableMap[T][]): Promise<void>;
  delete<T extends TableName>(table: T, key: string): Promise<void>;
  getAll<T extends TableName>(table: T, accountId?: string): Promise<TableMap[T][]>;
  query<T extends TableName>(
    table: T,
    predicate: (record: TableMap[T]) => boolean,
    accountId?: string,
  ): Promise<TableMap[T][]>;
  clearAccount(accountId: string): Promise<void>;
  getSchemaVersion(): Promise<number>;
}
