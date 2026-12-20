export interface RunRow { databaseId: number; headBranch: string; headSha: string; url?: string; status?: string }
export interface Step { name: string; status?: string; conclusion?: string }
export interface Job { name: string; status: string; conclusion?: string; steps?: Step[] }
export const WORKFLOW: string;
export function findRun(runs: RunRow[], tag: string, sha?: string): RunRow | null;
export function jobLine(job: Job): string;
export function changedLines(prev: Map<string, string>, jobs: Job[]): string[];
export function failures(jobs: Job[]): string[];
export function watchRelease(opts: { tag: string; sha?: string; cwd: string }): Promise<boolean>;
