import { Profile } from "@garmin/fitsdk";
import type {
  Cell,
  CiqSettingsFile,
  Definition,
  DocumentSummary,
  FieldInfo,
  Job,
  MessageInfo,
  RawValue,
  RecordRef,
  SingleEntryView,
  SourceInfo,
  TablePage,
  TableQuery,
  WireField,
} from "../model";
import { Metadata, words } from "../metadata/profile";
import { fieldKey, numberValue, valid } from "../protocol/binary";
import { type FitIndex, idleJob, readFit } from "../protocol/reader";
import { expandComponents } from "./components";
import { componentKeys, componentWire } from "../metadata/official";
import { positionCoordinates, positionFields } from "./positions";
import { readWorkspace } from "./workspace";
import { FIT_EPOCH, localDateKey } from "../protocol/time";
import type { SourceInput } from "./files";
import { isSetPath } from "./input";
import hrUtility from "@garmin/fitsdk/src/utils-hr-mesg.js";

export class FitDocument {
  readonly metadata: Metadata;
  readonly fields = new Map<string, FieldInfo[]>();
  private sourceRecords = new Map<number, Map<number, number[]>>();
  readonly messageInfo: MessageInfo[];
  readonly components = new Map<number, Record<string, RawValue>>();
  private componentFields = new Map<Definition, Set<string>>();
  readonly mergedHr = new Map<number, number>();
  readonly memo = new Map<number, Record<string, string>>();
  private filterCache = new Map<string, number[]>();
  private optionCache = new Map<string, string[]>();
  private projections = new WeakMap<
    ReadonlySet<string>,
    WeakMap<Definition, ReadonlySet<string> | null>
  >();
  private gpsPoints = 0;
  private hasMap = false;
  private startTimestamp?: number;
  private endTimestamp?: number;
  private sports = new Set<string>();
  private availableDates = new Set<string>();
  private constructor(
    readonly index: FitIndex,
    readonly filename: string,
    readonly sources: SourceInfo[] = [
      {
        id: 0,
        filename,
        bytes: index.bytes.length,
        start: 0,
        end: index.bytes.length,
        records: index.records.length,
      },
    ],
    readonly ciqSettings: CiqSettingsFile[] = [],
  ) {
    this.metadata = new Metadata(index);
    this.messageInfo = Array.from(index.messages, ([id, records]) => {
      const name = this.metadata.messageName(id);
      return {
        id,
        count: records.length,
        name,
        known: Boolean(Profile.messages[id]) || !name.startsWith("Message "),
      };
    });
  }
  static async open(
    bytes: Uint8Array,
    filename: string,
    job = idleJob(),
  ): Promise<FitDocument> {
    if (isSetPath(filename))
      return FitDocument.openSources([{ filename, bytes }], filename, job);
    const document = new FitDocument(await readFit(bytes, job), filename);
    await document.buildDerived(job);
    return document;
  }
  static async openSources(
    sources: SourceInput[],
    filename: string,
    job = idleJob(),
  ): Promise<FitDocument> {
    if (sources.length === 1 && !isSetPath(sources[0].filename)) {
      const document = new FitDocument(
        await readFit(sources[0].bytes, job),
        filename,
      );
      await document.buildDerived(job);
      return document;
    }
    const workspace = await readWorkspace(sources, job);
    if (sources.length === 1 && workspace.sources[0].error)
      throw new Error(workspace.sources[0].error);
    const document = new FitDocument(
      workspace.index,
      filename,
      workspace.sources,
      workspace.ciqSettings,
    );
    await document.buildDerived(job);
    return document;
  }
  sourceName(subfile: number): string {
    return (
      this.sources[this.index.subfiles[subfile]?.source ?? 0]?.filename ??
      this.filename
    );
  }
  recordIds(message: number, source?: number): number[] {
    return source === undefined
      ? (this.index.messages.get(message) ?? [])
      : (this.sourceRecords.get(source)?.get(message) ?? []);
  }
  hasComponent(definition: Definition, key: string): boolean {
    return this.componentFields.get(definition)?.has(key) ?? false;
  }
  summary(): DocumentSummary {
    return {
      filename: this.filename,
      sources: this.sources,
      bytes: this.index.bytes.length,
      records: this.index.records.length,
      gpsPoints: this.gpsPoints,
      startTimestamp: this.startTimestamp,
      endTimestamp: this.endTimestamp,
      availableDates: [...this.availableDates].sort(),
      durationSeconds: this.sources.reduce<number | undefined>(
        (total, source) => {
          if (
            source.startTimestamp === undefined ||
            source.endTimestamp === undefined
          )
            return total;
          return (total ?? 0) + source.endTimestamp - source.startTimestamp;
        },
        undefined,
      ),
      sports: [...this.sports],
      fileTypes: [
        ...new Set(
          this.index.subfiles.map((file) =>
            words(
              Profile.types.file[file.type ?? -1] ?? String(file.type ?? "-"),
            ),
          ),
        ),
        ...(this.ciqSettings.length ? ["Connect IQ settings"] : []),
      ],
      messages: this.messageInfo,
      subfiles: this.index.subfiles,
      diagnostics: this.index.diagnostics.slice(0, 50),
      diagnosticCount: this.index.diagnostics.length,
      hasMap: this.hasMap,
      hasCharts: this.index.records.length > 0,
      hasHrv: this.index.messages.has(78) || this.index.messages.has(132),
      repairable: this.index.diagnostics.some((d) => d.repair !== "none"),
      ...(this.ciqSettings.length ? { ciqSettings: this.ciqSettings } : {}),
    };
  }
  raw(id: number): Record<string, RawValue> {
    return this.metadata.raw(this.index.records[id]);
  }
  private projectedRaw(record: RecordRef, selected: ReadonlySet<string>) {
    let definitions = this.projections.get(selected);
    if (!definitions)
      this.projections.set(selected, (definitions = new WeakMap()));
    let keys = definitions.get(record.definition);
    if (keys === undefined) {
      const dependencies = new Set(selected);
      const profile = Profile.messages[record.definition.message];
      let fixed = true;
      for (const wire of record.definition.fields) {
        if (
          selected.has(fieldKey(wire)) &&
          !this.metadata.staticField(record, wire)
        )
          fixed = false;
        if (wire.developer !== undefined) continue;
        const field = profile?.fields[wire.id];
        const components = [field, ...(field?.subFields ?? [])].flatMap(
          (item) => item?.components ?? [],
        );
        for (const target of components) {
          if (!selected.has(String(target))) continue;
          dependencies.add(String(wire.id));
          if (field?.subFields.length) fixed = false;
          // A component can itself have controller-dependent metadata.
          if (profile.fields[Number(target)]?.subFields?.length) fixed = false;
        }
      }
      keys = fixed ? dependencies : null;
      definitions.set(record.definition, keys);
    }
    // Dynamic subfields, developer fields and guarded watch metadata retain
    // the complete raw record. Fixed projections decode only their dependencies.
    return this.metadata.raw(record, keys ?? undefined);
  }
  cells(
    id: number,
    derived = true,
    selected?: ReadonlySet<string>,
  ): Record<string, Cell> {
    const record = this.index.records[id];
    const raw = selected ? this.projectedRaw(record, selected) : this.raw(id);
    const result: Record<string, Cell> = {};
    for (const wire of record.definition.fields) {
      if (selected && !selected.has(fieldKey(wire))) continue;
      const info = this.metadata.field(record, wire, raw);
      result[fieldKey(wire)] = this.metadata.cell(
        record,
        wire,
        raw[fieldKey(wire)] ?? null,
        info,
      );
    }
    if (derived) {
      for (const [key, value] of Object.entries({
        ...expandComponents(record, raw),
        ...this.components.get(id),
      })) {
        if (selected && !selected.has(key)) continue;
        if (result[key]?.value !== null && result[key] !== undefined) continue;
        const wire = componentWire(record.definition.message, Number(key));
        if (!wire) continue;
        const info = this.metadata.field(record, wire, raw);
        result[key] = this.metadata.cell(record, wire, value, info);
      }
      if (
        record.definition.message === 20 &&
        (!selected || selected.has("3")) &&
        (result["3"]?.value === null || !result["3"]) &&
        this.mergedHr.has(id)
      )
        result["3"] = {
          raw: result["3"]?.raw ?? null,
          value: this.mergedHr.get(id)!,
          numeric: true,
        };
      for (const [key, value] of Object.entries(this.memo.get(id) ?? {})) {
        if (selected && !selected.has(key)) continue;
        result[key] = { raw: raw[key] ?? null, value, numeric: false };
      }
    }
    return result;
  }
  getFields(message: number, developer: boolean, source?: number): FieldInfo[] {
    const cacheKey = `${message}:${source ?? "all"}`;
    let fields = this.fields.get(cacheKey);
    if (!fields) {
      const found = new Map<string, FieldInfo>();
      const visited = new Set<DefinitionIdentity>();
      for (const id of this.recordIds(message, source)) {
        const record = this.index.records[id];
        if (visited.has(record.definition)) continue;
        visited.add(record.definition);
        const raw = this.raw(id);
        for (const field of record.definition.fields) {
          // A shared column must not borrow one record's subfield label or units.
          const dynamic =
            field.developer === undefined &&
            Profile.messages[message]?.fields[field.id]?.subFields.length;
          const info = this.metadata.field(record, field, dynamic ? {} : raw);
          if (
            !found.has(info.key) ||
            (found.get(info.key)?.unknown && !info.unknown)
          )
            found.set(info.key, info);
        }
        for (const key of this.componentFields.get(record.definition) ?? []) {
          const wire = componentWire(message, Number(key));
          if (wire && !found.has(key))
            found.set(
              key,
              this.metadata.field(
                record,
                wire,
                Profile.messages[message]?.fields[wire.id]?.subFields.length
                  ? {}
                  : raw,
              ),
            );
        }
      }
      if (
        message === 20 &&
        !found.has("3") &&
        this.recordIds(message, source).some((id) => this.mergedHr.has(id))
      )
        found.set("3", {
          key: "3",
          id: 3,
          name: "Heart rate",
          units: "bpm",
          type: "uint8",
          unknown: false,
          developer: false,
        });
      fields = Array.from(found.values()).sort((a, b) =>
        a.id === 253
          ? -1
          : b.id === 253
            ? 1
            : Number(a.developer) - Number(b.developer) || a.id - b.id,
      );
      this.fields.set(cacheKey, fields);
    }
    return developer ? fields : fields.filter((f) => !f.unknown);
  }
  async table(query: TableQuery, job = idleJob()): Promise<TablePage> {
    const fields = this.getFields(query.message, query.developer);
    const source = this.index.messages.get(query.message) ?? [];
    const filters = Object.entries(query.filters ?? {}).filter(
      ([, values]) => values.length,
    );
    const cacheKey = JSON.stringify([query.message, query.developer, filters]);
    let filtered = this.filterCache.get(cacheKey);
    if (!filtered) {
      if (!filters.length) filtered = source;
      else {
        filtered = [];
        const keys = new Set(filters.map(([key]) => key));
        for (let i = 0; i < source.length; i++) {
          const cells = this.cells(source[i], !query.developer, keys);
          if (
            filters.every(([key, values]) =>
              values.includes(
                printValue(
                  cells[key]?.[query.developer ? "raw" : "value"] ?? null,
                ),
              ),
            )
          )
            filtered.push(source[i]);
          if (i % 512 === 0) await job.yield();
        }
      }
      if (this.filterCache.size >= 12)
        this.filterCache.delete(this.filterCache.keys().next().value!);
      this.filterCache.set(cacheKey, filtered);
    }
    const size = Math.min(1000, Math.max(1, Math.trunc(query.size) || 20));
    const pages = Math.max(1, Math.ceil(filtered.length / size));
    let page = Math.min(pages - 1, Math.max(0, Math.trunc(query.page) || 0));
    let selected: number | undefined;
    if (query.target !== undefined && filtered.length) {
      let low = 0;
      let high = filtered.length;
      while (low < high) {
        const middle = low + Math.floor((high - low) / 2);
        if (filtered[middle] < query.target) low = middle + 1;
        else high = middle;
      }
      let nearest = Math.min(low, filtered.length - 1);
      if (
        low > 0 &&
        Math.abs(filtered[low - 1] - query.target) <=
          Math.abs(filtered[nearest] - query.target)
      )
        nearest = low - 1;
      selected = filtered[nearest];
      page = Math.floor(nearest / size);
    } else if (query.timestamp !== undefined) {
      let bestDistance = Infinity;
      for (let i = 0; i < filtered.length; i++) {
        const record = this.index.records[filtered[i]];
        const distance =
          record.timestamp === undefined
            ? Infinity
            : Math.abs(record.timestamp - query.timestamp!);
        if (distance < bestDistance) {
          bestDistance = distance;
          selected = filtered[i];
          page = Math.floor(i / size);
          if (distance === 0) break;
        }
        if (i % 4096 === 0) await job.yield();
      }
    }
    return {
      message: this.messageInfo.find((m) => m.id === query.message) ?? {
        id: query.message,
        name: `Message ${query.message}`,
        count: 0,
        known: false,
      },
      fields,
      rows: filtered.slice(page * size, (page + 1) * size).map((id) => ({
        index: id,
        offset: this.index.records[id].offset,
        subfile: this.index.records[id].subfile,
        cells: this.cells(id, !query.developer),
      })),
      total: filtered.length,
      page,
      size,
      selected,
    };
  }
  async filterOptions(
    message: number,
    developer: boolean,
    field: string,
    job = idleJob(),
  ) {
    const key = JSON.stringify([message, developer, field]);
    const cached = this.optionCache.get(key);
    if (cached) return cached;
    const values = new Set<string>();
    const keys = new Set([field]);
    const records = this.recordIds(message);
    for (let i = 0; i < records.length; i++) {
      if (i % 512 === 0) await job.yield();
      const cell = this.cells(records[i], !developer, keys)[field];
      values.add(printValue(cell?.[developer ? "raw" : "value"] ?? null));
    }
    const options = [...values].sort();
    this.optionCache.set(key, options);
    return options;
  }
  async singletons(
    developer: boolean,
    job = idleJob(),
  ): Promise<SingleEntryView> {
    const entries: SingleEntryView["entries"] = [];
    for (const message of this.messageInfo) {
      if (message.count !== 1 || !message.known) continue;
      const id = this.index.messages.get(message.id)![0];
      const record = this.index.records[id];
      entries.push({
        message,
        fields: this.getFields(message.id, developer),
        row: {
          index: id,
          offset: record.offset,
          subfile: record.subfile,
          cells: this.cells(id, !developer),
        },
      });
      await job.yield();
    }
    return { entries };
  }
  private async buildDerived(job: Job): Promise<void> {
    let dayStart = Infinity;
    let dayEnd = -Infinity;
    const addDate = (time: number | undefined) => {
      if (time === undefined || !Number.isFinite(time)) return;
      const ms = FIT_EPOCH + time * 1000;
      if (ms >= dayStart && ms < dayEnd) return;
      const day = new Date(ms);
      if (!Number.isFinite(day.getTime())) return;
      this.availableDates.add(localDateKey(time));
      day.setHours(0, 0, 0, 0);
      dayStart = day.getTime();
      day.setDate(day.getDate() + 1);
      dayEnd = day.getTime();
    };
    const positions = new Map<
      Definition,
      { latitude: WireField; longitude: WireField }
    >();
    const positionTimes = new Map<number, number>();
    const derivedFields = new Map<Definition, Set<string>>();
    const accumulatedFields = new Map<Definition, WireField[]>();
    const componentSources = new Set<Definition>();
    const speedFields = new Map<Definition, WireField>();
    const dynamicComponents = new Set<Definition>();
    const recordBounds = new Map<number, [number, number]>();
    const motionBounds = new Map<number, [number, number]>();
    const addBounds = (
      bounds: Map<number, [number, number]>,
      subfile: number,
      time: number,
    ) => {
      if (!Number.isFinite(time)) return;
      const range = bounds.get(subfile);
      if (range) {
        range[0] = Math.min(range[0], time);
        range[1] = Math.max(range[1], time);
      } else bounds.set(subfile, [time, time]);
    };
    for (const definition of this.index.definitions) {
      // Loading needs timing, positions and accumulated components, not every sensor array.
      const selected = new Set<string>();
      derivedFields.set(definition, selected);
      this.componentFields.set(definition, componentKeys(definition));
      if (definition.message === 20)
        [0, 1, 6, 73].forEach((id) => selected.add(String(id)));
      if (definition.message === 164 || definition.message === 165) {
        selected.add("0");
        selected.add("1");
      }
      const profile = Profile.messages[definition.message];
      const accumulated: WireField[] = [];
      for (const wire of definition.fields) {
        if (wire.developer !== undefined) continue;
        const field = profile?.fields[wire.id];
        if (field?.isAccumulated) accumulated.push(wire);
        if (
          field?.components?.some(
            (key) => profile.fields[Number(key)]?.isAccumulated,
          ) ||
          field?.subFields.some((sub) => sub.hasComponents)
        )
          componentSources.add(definition);
        if (
          definition.message === 20 &&
          (wire.id === 73 || (wire.id === 6 && !speedFields.has(definition)))
        )
          speedFields.set(definition, wire);
        if (field?.subFields.some((sub) => sub.hasComponents)) {
          dynamicComponents.add(definition);
          selected.add(String(wire.id));
          for (const sub of field.subFields)
            for (const condition of sub.map) {
              const controller = Object.values(profile.fields).find(
                (candidate) => candidate.name === condition.name,
              );
              if (controller) selected.add(String(controller.num));
            }
        }
        if (
          field?.isAccumulated ||
          (field?.hasComponents &&
            field.components.some(
              (key) => profile.fields[Number(key)]?.isAccumulated,
            ))
        )
          selected.add(String(wire.id));
      }
      const fields = positionFields(definition.message);
      if (accumulated.length) accumulatedFields.set(definition, accumulated);
      if (!fields) continue;
      [fields.latitude, fields.longitude, fields.timestamp, 254].forEach(
        (id) => {
          if (id !== undefined) selected.add(String(id));
        },
      );
      if (fields.timestamp !== undefined)
        positionTimes.set(definition.message, fields.timestamp);
      const latitude = definition.fields.find(
        (field) =>
          field.developer === undefined && field.id === fields.latitude,
      );
      const longitude = definition.fields.find(
        (field) =>
          field.developer === undefined && field.id === fields.longitude,
      );
      if (latitude && longitude)
        positions.set(definition, { latitude, longitude });
    }
    const accumulators = new Map<string, number>();
    let previous: RecordRef | undefined;
    let previousLat: number | undefined;
    let previousLon: number | undefined;
    const hrMessages = new Map<
      number,
      {
        timestamp?: number;
        fractionalTimestamp?: number;
        filteredBpm: number[];
        eventTimestamp: number[];
      }[]
    >();
    for (let id = 0; id < this.index.records.length; id++) {
      const record = this.index.records[id];
      const raw = this.metadata.raw(
        record,
        derivedFields.get(record.definition),
      );
      if (dynamicComponents.has(record.definition))
        for (const key of componentKeys(record.definition, raw))
          this.componentFields.get(record.definition)!.add(key);
      addDate(record.timestamp);
      if (
        record.timestamp !== undefined &&
        (record.definition.message === 164 || record.definition.message === 165)
      ) {
        const ms = raw["0"];
        const offsets = raw["1"];
        const anchored = typeof ms === "number" && valid(ms, 4);
        const base = record.timestamp + (anchored ? ms / 1000 : 0);
        let sampled = false;
        for (const offset of Array.isArray(offsets) ? offsets : [offsets]) {
          if (!anchored || typeof offset !== "number" || !valid(offset, 4))
            continue;
          const time = base + offset / 1000;
          addDate(time);
          addBounds(motionBounds, record.subfile, time);
          sampled = true;
        }
        if (!sampled) {
          addDate(base);
          addBounds(motionBounds, record.subfile, base);
        }
      }
      const positionTimestamp = positionTimes.get(record.definition.message);
      if (record.timestamp === undefined && positionTimestamp !== undefined) {
        const time = raw[String(positionTimestamp)];
        if (typeof time === "number" && valid(time, 6)) addDate(time);
      }
      if (this.sources.length > 1) {
        const source = this.index.subfiles[record.subfile].source!;
        const messages =
          this.sourceRecords.get(source) ?? new Map<number, number[]>();
        const ids = messages.get(record.definition.message) ?? [];
        ids.push(id);
        messages.set(record.definition.message, ids);
        this.sourceRecords.set(source, messages);
      }
      const position = !this.hasMap && positions.get(record.definition);
      if (position) {
        const coordinate = (wire: WireField) =>
          this.metadata.cell(
            record,
            wire,
            raw[String(wire.id)] ?? null,
            this.metadata.field(record, wire, raw),
          ).value;
        this.hasMap = Boolean(
          positionCoordinates(
            coordinate(position.latitude),
            coordinate(position.longitude),
          ),
        );
      }
      const sportField =
        record.definition.message === 12
          ? "0"
          : record.definition.message === 18
            ? "5"
            : record.definition.message === 19
              ? "25"
              : undefined;
      if (sportField) {
        const sport = this.cells(id, false)[sportField]?.value;
        if (typeof sport === "string" || typeof sport === "number")
          this.sports.add(String(sport));
      }
      const accumulated = accumulatedFields.get(record.definition);
      if (accumulated)
        for (const field of accumulated) {
          const value = raw[String(field.id)];
          if (typeof value === "number" && valid(value, field.type))
            accumulators.set(
              `${record.subfile}:${record.definition.message}:${field.id}`,
              value,
            );
        }
      if (componentSources.has(record.definition)) {
        const extra = expandComponents(record, raw, accumulators);
        if (Object.keys(extra).length) this.components.set(id, extra);
      }
      if (record.definition.message === 132) {
        const cells = this.cells(id);
        const bpm = cells["6"]?.value;
        const time = cells["9"]?.value;
        const samples = Array.isArray(bpm) ? bpm : [bpm];
        const events = Array.isArray(time) ? time : [time];
        if (
          samples.length === events.length &&
          samples.every((v) => typeof v === "number") &&
          events.every((v) => typeof v === "number")
        ) {
          const list = hrMessages.get(record.subfile) ?? [];
          list.push({
            timestamp: record.timestamp,
            fractionalTimestamp:
              typeof cells["0"]?.value === "number"
                ? cells["0"].value
                : undefined,
            filteredBpm: samples as number[],
            eventTimestamp: events as number[],
          });
          hrMessages.set(record.subfile, list);
        }
      }
      if (record.definition.message === 20) {
        const speed = numberValue(raw["73"] ?? raw["6"]);
        const speedField = speedFields.get(record.definition);
        if (
          speed !== undefined &&
          speedField &&
          valid(speed, speedField.type) &&
          speed > 100000
        )
          this.index.diagnostics.push({
            id: `speed:${id}`,
            severity: "warning",
            code: "speed-range",
            message:
              "Recorded speed exceeds 100 m/s. The original reading is retained.",
            subfile: record.subfile,
            offset: record.offset,
            end: record.end,
            record: id,
            repair: "none",
          });
        const t = record.timestamp;
        if (t !== undefined) addBounds(recordBounds, record.subfile, t);
        if (
          previous?.subfile === record.subfile &&
          t !== undefined &&
          previous.timestamp !== undefined &&
          t <= previous.timestamp
        )
          this.index.diagnostics.push({
            id: `time:${id}`,
            severity: "warning",
            code: "timestamp-order",
            message:
              "The record timestamp repeats or moves backwards. The record is retained.",
            subfile: record.subfile,
            offset: record.offset,
            end: record.end,
            record: id,
            repair: "none",
          });
        const lat = numberValue(raw["0"]);
        const lon = numberValue(raw["1"]);
        if (
          lat !== undefined &&
          lon !== undefined &&
          valid(lat, 5) &&
          valid(lon, 5)
        ) {
          this.gpsPoints++;
          if (
            previous?.subfile === record.subfile &&
            previousLat !== undefined &&
            previousLon !== undefined &&
            Math.abs(lat - previousLat) + Math.abs(lon - previousLon) > 12000000
          )
            this.index.diagnostics.push({
              id: `gps:${id}`,
              severity: "warning",
              code: "gps-jump",
              message:
                "The position changes abruptly. The original coordinates are retained.",
              subfile: record.subfile,
              offset: record.offset,
              end: record.end,
              record: id,
              repair: "none",
            });
          previousLat = lat;
          previousLon = lon;
        }
        previous = record;
      }
      if (id % 1024 === 0) {
        job.progress(id, this.index.records.length, "Indexing fields");
        await job.yield();
      }
    }
    for (const file of this.index.subfiles) {
      const bounds =
        recordBounds.get(file.index) ?? motionBounds.get(file.index);
      if (!bounds) continue;
      const [start, end] = bounds;
      this.startTimestamp = Math.min(this.startTimestamp ?? start, start);
      this.endTimestamp = Math.max(this.endTimestamp ?? end, end);
      const source = this.sources[file.source ?? 0];
      source.startTimestamp = Math.min(source.startTimestamp ?? start, start);
      source.endTimestamp = Math.max(source.endTimestamp ?? end, end);
    }
    for (const [subfile, messages] of hrMessages) {
      try {
        const samples = hrUtility.expandHeartRates(messages);
        let cursor = 0;
        let previousTime: number | undefined;
        for (const id of this.index.messages.get(20) ?? []) {
          const record = this.index.records[id];
          if (record.subfile !== subfile || record.timestamp === undefined)
            continue;
          const before = previousTime ?? record.timestamp - 1;
          let sum = 0;
          let count = 0;
          while (
            cursor < samples.length &&
            samples[cursor].timestamp <= record.timestamp
          ) {
            if (samples[cursor].timestamp > before) {
              sum += samples[cursor].heartRate;
              count++;
            }
            cursor++;
          }
          if (count) this.mergedHr.set(id, Math.round(sum / count));
          previousTime = record.timestamp;
          if (id % 1024 === 0) await job.yield();
        }
      } catch {
        const file = this.index.subfiles[subfile];
        this.index.diagnostics.push({
          id: `hr:${subfile}`,
          severity: "warning",
          code: "hr-timing",
          message:
            "Heart-rate samples could not be anchored reliably. Raw HR messages are retained.",
          subfile,
          offset: file.bodyStart,
          end: file.bodyEnd,
          repair: "none",
        });
      }
    }
    const memoRecords = this.index.messages.get(145) ?? [];
    if (!memoRecords.length) return;
    // Parent indexes are per-message ordinals within each FIT subfile.
    const parents = new Map<string, number[]>();
    for (let id = 0; id < this.index.records.length; id++) {
      const record = this.index.records[id];
      const key = `${record.subfile}:${record.definition.message}`;
      const ids = parents.get(key);
      if (ids) ids.push(id);
      else parents.set(key, [id]);
      if (id % 1024 === 0) await job.yield();
    }
    const parts = new Map<
      string,
      { id: number; key: string; pieces: { order: number; bytes: number[] }[] }
    >();
    for (let memoIndex = 0; memoIndex < memoRecords.length; memoIndex++) {
      if (memoIndex % 1024 === 0) await job.yield();
      const id = memoRecords[memoIndex];
      const record = this.index.records[id];
      const raw = this.raw(id);
      const message = numberValue(raw["1"]);
      const parent = numberValue(raw["2"]);
      const field = numberValue(raw["3"]);
      if (
        message === undefined ||
        parent === undefined ||
        field === undefined ||
        !valid(message, 4) ||
        !valid(parent, 4) ||
        !valid(field, 2)
      )
        continue;
      const target = parents.get(`${record.subfile}:${message}`)?.[
        parent & 0x0fff
      ];
      if (target === undefined) continue;
      const key = `${target}:${field}`;
      const item = parts.get(key) ?? {
        id: target,
        key: String(field),
        pieces: [],
      };
      const data = raw["4"] ?? raw["0"];
      const values = Array.isArray(data) ? data : [data];
      item.pieces.push({
        order: numberValue(raw["250"]) ?? 0,
        bytes: values.filter((v): v is number => typeof v === "number"),
      });
      parts.set(key, item);
    }
    for (const item of parts.values()) {
      let sorted = item.pieces;
      for (let width = 1; width < sorted.length; width *= 2) {
        const next: typeof sorted = [];
        for (let start = 0; start < sorted.length; start += width * 2) {
          const middle = Math.min(start + width, sorted.length);
          const end = Math.min(start + width * 2, sorted.length);
          let left = start;
          let right = middle;
          while (left < middle || right < end) {
            next.push(
              right === end ||
                (left < middle && sorted[left].order <= sorted[right].order)
                ? sorted[left++]
                : sorted[right++],
            );
            if (next.length % 1024 === 0) await job.yield();
          }
        }
        sorted = next;
      }
      const decoder = new TextDecoder();
      const text: string[] = [];
      for (const piece of sorted) {
        text.push(
          decoder.decode(Uint8Array.from(piece.bytes), { stream: true }),
        );
        await job.yield();
      }
      text.push(decoder.decode());
      this.memo.set(item.id, {
        ...this.memo.get(item.id),
        [item.key]: text.join("").replace(/\0+$/, ""),
      });
    }
  }
}
type DefinitionIdentity = RecordRef["definition"];
export function printValue(value: RawValue | undefined): string {
  if (value === null || value === undefined) return "-";
  if (Array.isArray(value)) return `[${value.map(printValue).join(", ")}]`;
  if (typeof value === "number")
    return Number.isFinite(value) ? String(value) : "-";
  return String(value);
}
