// Types for the tests. The importer itself is plain JavaScript.
export const TRACKER_FILE: string;
export function localOrigin(value: string): string;
export function isPlanFile(name: string): boolean;
export function rangeSeconds(text: string): number;
export function targetLength(text: string): number | null;
export function splitShots(text: string): string[];
export function parsePlan(name: string, markdown: string): any;
export function parseTracker(markdown: string): any[];
export function parseFiles(files: { name: string; text: string }[]): {
  records: any[];
  skipped: string[];
  hasTracker: boolean;
};
export function counts(record: any): Record<string, number>;
export function findExisting(records: any[], url: string, fetcher: any): Promise<(string | null)[]>;
export function importRecords(
  records: any[],
  url: string,
  fetcher: any
): Promise<{ record: any; outcome: string; error?: string }[]>;
