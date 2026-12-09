'use client';
import { createContext } from 'react';

export type CompareBaseline = { path: string; name: string };
export interface FileCompareContextValue {
  baseline: CompareBaseline | null;
  openLocalEditor: (path: string) => void;
}
export const FileCompareContext = createContext<FileCompareContextValue>({
  baseline: null,
  openLocalEditor: () => {},
});
