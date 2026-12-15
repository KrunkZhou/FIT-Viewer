import type { CiqDictionary, CiqScalar } from "./protocol/ciq-settings";

export type Scalar = number | bigint | string | null;
export type RawValue = Scalar | Scalar[];
export type DisplayValue = Scalar | Scalar[];

export interface WireField {
  id: number;
  size: number;
  type: number;
  developer?: number;
}
export interface Definition {
  message: number;
  local: number;
  littleEndian: boolean;
  fields: WireField[];
  offset: number;
  end: number;
  subfile: number;
}
export interface RecordRef {
  definition: Definition;
  offset: number;
  end: number;
  subfile: number;
  timestamp?: number;
  compressed: boolean;
}
export interface Subfile {
  index: number;
  source?: number;
  start: number;
  headerSize: number;
  bodyStart: number;
  declaredEnd: number;
  bodyEnd: number;
  end: number;
  profileVersion: number;
  manufacturer?: number;
  product?: number;
  type?: number;
  safePrefix: boolean;
}
export interface Diagnostic {
  id: string;
  severity: "warning" | "error";
  code: string;
  message: string;
  subfile: number;
  source?: number;
  offset: number;
  end: number;
  record?: number;
  messageId?: number;
  repair: "header" | "crc" | "tail" | "summary" | "none";
}
export interface FieldInfo {
  key: string;
  id: number;
  name: string;
  type: string;
  units: string;
  unknown: boolean;
  developer: boolean;
  description?: string;
  scale?: number;
  offset?: number;
  values?: Record<string, string>;
  bitmask?: boolean;
  semicircles?: boolean;
}
export interface MessageInfo {
  id: number;
  name: string;
  count: number;
  known: boolean;
}
export interface DocumentSummary {
  filename: string;
  sources: SourceInfo[];
  bytes: number;
  records: number;
  gpsPoints: number;
  startTimestamp?: number;
  endTimestamp?: number;
  durationSeconds?: number;
  availableDates: string[];
  sports: string[];
  fileTypes: string[];
  messages: MessageInfo[];
  subfiles: Subfile[];
  diagnostics: Diagnostic[];
  diagnosticCount: number;
  hasMap: boolean;
  hasCharts: boolean;
  hasHrv: boolean;
  repairable: boolean;
  ciqSettings?: CiqSettingsFile[];
}
export interface CiqSettingsFile {
  source: number;
  filename: string;
  settings: CiqDictionary;
}
export interface CiqSettingsEdit {
  path: number[];
  value: CiqScalar;
}
export interface SourceInfo {
  id: number;
  filename: string;
  bytes: number;
  start: number;
  end: number;
  records: number;
  startTimestamp?: number;
  endTimestamp?: number;
  error?: string;
}
export interface Cell {
  raw: RawValue;
  value: DisplayValue;
  numeric: boolean;
}
export interface TableRow {
  index: number;
  offset: number;
  subfile: number;
  cells: Record<string, Cell>;
}
export interface TableQuery {
  message: number;
  developer: boolean;
  page: number;
  size: number;
  filters?: Record<string, string[]>;
  timestamp?: number;
  target?: number;
}
export interface TablePage {
  message: MessageInfo;
  fields: FieldInfo[];
  rows: TableRow[];
  total: number;
  page: number;
  size: number;
  selected?: number;
}
export interface SingleEntryView {
  entries: { message: MessageInfo; fields: FieldInfo[]; row: TableRow }[];
}
export interface DiagnosticPage {
  issues: Diagnostic[];
  total: number;
  page: number;
  size: number;
}
export interface Sensor {
  key: string;
  name: string;
  label?: string;
  units: string;
  axis?: "time" | "sample";
  source?: number;
  sourceName?: string;
  message?: number;
  field?: string;
  pointCount?: number;
}
export interface ChartPoint {
  record?: number;
  sourceName?: string;
  time: number;
  value: number | null;
}
export type ChartDetail = "standard" | "high" | "maximum";
export interface ChartQuery {
  sensors: string[];
  width: number;
  start?: number;
  end?: number;
  developer: boolean;
  filter?: { min?: number; max?: number };
  dates?: TimeRange;
  detail?: ChartDetail;
}
export interface TimeRange {
  start?: number;
  end?: number;
  intervals?: { start: number; end: number }[];
}
export interface ChartData {
  display?: ChartDisplay[];
  sensors: Sensor[];
  series: Record<string, ChartPoint[]>;
  start: number;
  end: number;
}

export interface ChartDisplay {
  timeBounds?: [number, number];
  members: string[];
  lines: { sensor: Sensor; members: string[]; points: ChartPoint[] }[];
  points: ChartPoint[];
}
export interface Position {
  lat: number;
  lon: number;
  time?: number;
  elevation?: number;
  distance?: number;
  record: number;
}
export interface PointViewport {
  west: number;
  east: number;
  south: number;
  north: number;
  columns: number;
  rows: number;
}
export interface MapPoint extends Position {
  message?: number;
  name?: string;
  route?: number;
  kind: "waypoint" | "lap" | "distance" | "start" | "finish";
}
export interface RecordTarget {
  message: number;
  record: number;
}
export interface MapData {
  tracks: Position[][];
  points: MapPoint[];
  routeNames?: string[];
  playback?: { id: number; routes: MapPlaybackRoute[] };
}
export interface MapPlaybackRoute {
  route: number;
  start: number;
  end: number;
  count: number;
}
export interface MapPlaybackPosition extends Position {
  route: number;
  time: number;
}
export interface ExportQuery {
  format: "csv" | "gpx" | "geojson" | "hrv" | "json" | "fit" | "set";
  settings?: { source: number; edits: CiqSettingsEdit[] };
  message?: number;
  developer?: boolean;
  timeFormat?: "iso" | "localized";
  locale?: string;
  timezone?: string;
  sensors?: string[];
  withLaps?: boolean;
  dates?: TimeRange;
}
export interface ExportResult {
  blob: Blob;
  streamed?: boolean;
  filename: string;
  partial?: boolean;
  generated?: string[];
  unresolved?: string[];
}
export type RequestPayload = (
  | {
      kind: "open";
      file: import("./document/input").DocumentInput;
      filename?: string;
      limit: number;
    }
  | { kind: "summary" }
  | { kind: "table"; query: TableQuery }
  | {
      kind: "filter-options";
      message: number;
      developer: boolean;
      field: string;
    }
  | { kind: "singletons"; developer: boolean }
  | { kind: "sensor-candidates"; developer: boolean }
  | { kind: "chart"; query: ChartQuery }
  | { kind: "map"; dates?: TimeRange }
  | { kind: "map-position"; mapId: number; time: number; routes: number[] }
  | {
      kind: "map-nearest";
      mapId: number;
      route: number;
      lat: number;
      lon: number;
    }
  | {
      kind: "map-viewport";
      mapId: number;
      hidden: number[];
      viewport: PointViewport;
    }
  | { kind: "diagnostics"; page: number; size: number }
  | { kind: "export"; query: ExportQuery; stream?: WritableStream<Uint8Array> }
  | { kind: "cancel"; target: number }
  | { kind: "dispose" }
) & { source?: number };
export type WorkerRequest = RequestPayload & {
  requestId: number;
  documentId: number;
};
export type WorkerResponsePayload =
  | {
      kind: "result";
      result:
        | DocumentSummary
        | TablePage
        | string[]
        | SingleEntryView
        | DiagnosticPage
        | ChartData
        | Sensor[]
        | MapData
        | MapPlaybackPosition
        | Position
        | Position[][]
        | ExportResult
        | null;
    }
  | { kind: "progress"; completed: number; total: number; phase: string }
  | {
      kind: "error";
      message: string;
      aborted?: boolean;
      code?: "import-size-limit";
    };
export type WorkerResponse = WorkerResponsePayload & {
  requestId: number;
  documentId: number;
};
export interface Job {
  signal: AbortSignal;
  progress: (completed: number, total: number, phase: string) => void;
  yield: () => Promise<void>;
}
