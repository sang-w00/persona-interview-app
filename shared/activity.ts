export interface ActivityRow {
  id: string; at: number; visitor: string; meeting: string; action: string; outcome: string; reason: string; http: number; problem: number;
}
export interface ActivityFilter { before: number; cursor: string; meeting: string; visitor: string; problems: boolean }
export interface ActivityPage { rows: ActivityRow[]; more: boolean }
