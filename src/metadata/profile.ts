import { Profile } from "@garmin/fitsdk";
import watchReference from "./watch-settings.json";
import { garminExtensions, garminValues } from "./garmin-extensions";
import type {
  Cell,
  Definition,
  FieldInfo,
  RawValue,
  RecordRef,
  Scalar,
  WireField,
} from "../model";
import type { FitIndex } from "../protocol/reader";
import {
  fieldKey,
  numberValue,
  readValue,
  TYPE_NAMES,
  valid,
} from "../protocol/binary";

import { timestampIso } from "../protocol/time";
import { activeField } from "./official";
export const words = (value: string): string =>
  value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
interface WatchField {
  fieldName: string;
  type?: string;
  units?: string;
  scale?: number;
  offset?: number;
  description: string;
  values?: Record<string, string>;
  bitmask?: boolean;
  baseType?: number;
  fieldSize?: number;
  recordGuard?: {
    fields: { number: number; baseType: number; size: number }[];
    exactLayout: boolean;
    messageIndexRequired: boolean;
    messageIndexMinimum?: number;
    messageIndexMaximum?: number;
  };
}
const watch = watchReference as {
  deviceModel: { manufacturer: number; product: number };
  messages: Record<
    string,
    { messageName: string; fields: Record<string, WatchField> }
  >;
};
interface DeveloperInfo {
  type: number;
  name: string;
  units: string;
  scale: number;
  offset: number;
  position: number;
  array: boolean;
}
const first = <T>(value: T | T[] | undefined, fallback: T): T =>
  Array.isArray(value) ? (value[0] ?? fallback) : (value ?? fallback);

function fixedBigInt(value: bigint, scale: number, offset: number): string {
  if (
    !Number.isSafeInteger(scale) ||
    scale < 1 ||
    !Number.isSafeInteger(offset)
  )
    return value.toString();
  const denominator = BigInt(scale);
  const numerator = value - BigInt(offset) * denominator;
  const sign = numerator < 0n ? "-" : "";
  const magnitude = numerator < 0n ? -numerator : numerator;
  const remainder = magnitude % denominator;
  if (!remainder) return `${sign}${magnitude / denominator}`;
  let reduced = scale;
  let twos = 0;
  let fives = 0;
  while (reduced % 2 === 0) {
    reduced /= 2;
    twos++;
  }
  while (reduced % 5 === 0) {
    reduced /= 5;
    fives++;
  }
  if (reduced !== 1) return `${numerator}/${denominator}`;
  const decimals = Math.max(twos, fives);
  const fraction = ((remainder * 10n ** BigInt(decimals)) / denominator)
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  return `${sign}${magnitude / denominator}.${fraction}`;
}

export class Metadata {
  private developers = new Map<string, DeveloperInfo[]>();
  private fieldCache = new WeakMap<Definition, Map<string, FieldInfo>>();
  private layouts = new WeakMap<
    Definition,
    Map<
      boolean,
      {
        field: WireField;
        key: string;
        offset: number;
        array?: boolean;
      }[]
    >
  >();
  constructor(readonly index: FitIndex) {
    for (const id of index.messages.get(206) ?? []) {
      const record = index.records[id];
      const data = index.raw(record);
      const developer = numberValue(data["0"]);
      const field = numberValue(data["1"]);
      const type = numberValue(data["2"]);
      if (developer === undefined || field === undefined || type === undefined)
        continue;
      const key = `${record.subfile}:${developer}:${field}`;
      const descriptions = this.developers.get(key) ?? [];
      descriptions.push({
        type: type & 31,
        name:
          typeof data["3"] === "string"
            ? data["3"]
            : `Developer ${developer}:${field}`,
        units: typeof data["8"] === "string" ? data["8"] : "",
        scale: numberValue(data["6"]) || 1,
        offset: numberValue(data["7"]) ?? 0,
        position: record.offset,
        array: (numberValue(data["4"]) ?? 0) > 0,
      });
      this.developers.set(key, descriptions);
    }
  }
  developer(record: RecordRef, field: WireField): DeveloperInfo | undefined {
    const descriptions = this.developers.get(
      `${record.subfile}:${field.developer}:${field.id}`,
    );
    return (
      descriptions?.findLast((d) => d.position <= record.offset) ??
      descriptions?.[0]
    );
  }
  staticField(
    record: RecordRef,
    wire: WireField,
  ): { info: FieldInfo; array: boolean } | undefined {
    if (wire.developer !== undefined) return;
    this.field(record, wire, {});
    const info = this.fieldCache
      .get(record.definition)
      ?.get(`fixed:${fieldKey(wire)}:${wire.type}:${wire.size}`);
    if (!info) return;
    return {
      info,
      array: Boolean(
        Profile.messages[record.definition.message]?.fields[wire.id]?.array ??
        this.garminField(record, wire)?.array,
      ),
    };
  }
  raw(
    record: RecordRef,
    selected?: ReadonlySet<string>,
  ): Record<string, RawValue> {
    let modes = this.layouts.get(record.definition);
    if (!modes) this.layouts.set(record.definition, (modes = new Map()));
    let layout = modes.get(record.compressed);
    if (!layout) {
      layout = [];
      let offset = 1;
      for (const field of record.definition.fields) {
        if (
          record.compressed &&
          field.id === 253 &&
          field.developer === undefined
        )
          continue;
        layout.push({
          field,
          key: fieldKey(field),
          offset,
          array:
            field.developer === undefined
              ? (Profile.messages[record.definition.message]?.fields[field.id]
                  ?.array ?? this.garminField(record, field)?.array)
              : undefined,
        });
        offset += field.size;
      }
      modes.set(record.compressed, layout);
    }
    const result: Record<string, RawValue> = {};
    const segment = this.index.bytes.segment(record.offset);
    for (const { field, key, offset, array: nativeArray } of layout) {
      if (selected && !selected.has(key)) continue;
      const developer =
        field.developer === undefined
          ? undefined
          : this.developer(record, field);
      const type =
        field.developer === undefined
          ? field.type
          : (developer?.type ?? field.type);
      const value = readValue(
        segment.view,
        record.offset - segment.start + offset,
        type === field.type ? field : { ...field, type },
        record.definition.littleEndian,
      );
      const array =
        field.developer === undefined ? nativeArray : developer?.array;
      result[key] =
        array && !Array.isArray(value) && typeof value !== "string"
          ? [value]
          : value;
    }
    if (record.timestamp !== undefined && (!selected || selected.has("253")))
      result["253"] = record.timestamp;
    return result;
  }
  watchField(
    record: RecordRef,
    field: WireField,
    raw: Record<string, RawValue>,
  ): WatchField | undefined {
    const file = this.index.subfiles[record.subfile];
    if (
      file.manufacturer !== watch.deviceModel.manufacturer ||
      file.product !== watch.deviceModel.product ||
      field.developer !== undefined
    )
      return;
    const info = watch.messages[record.definition.message]?.fields[field.id];
    if (
      !info ||
      (info.baseType !== undefined && (info.baseType & 31) !== field.type) ||
      (info.fieldSize !== undefined && info.fieldSize !== field.size)
    )
      return;
    const guard = info.recordGuard;
    if (guard) {
      const fields = record.definition.fields.filter(
        (f) => f.developer === undefined,
      );
      if (
        (guard.exactLayout && fields.length !== guard.fields.length) ||
        guard.fields.some(
          (g) =>
            !fields.some(
              (f) =>
                f.id === g.number &&
                f.type === (g.baseType & 31) &&
                f.size === g.size,
            ),
        )
      )
        return;
      if (guard.messageIndexRequired) {
        const slot = numberValue(raw["254"]);
        if (
          slot === undefined ||
          slot < (guard.messageIndexMinimum ?? 0) ||
          slot > (guard.messageIndexMaximum ?? Infinity)
        )
          return;
      }
    }
    return info;
  }
  messageName(message: number): string {
    const official = Profile.messages[message];
    if (official) return words(official.name);
    const extension = garminExtensions[message];
    if (
      extension &&
      this.index.messages.get(message)?.some((id) => {
        const record = this.index.records[id];
        return record.definition.fields.some((f) =>
          this.garminField(record, f),
        );
      })
    )
      return extension.name;
    const settings = watch.messages[message];
    if (!settings) return `Message ${message}`;
    const match = this.index.messages.get(message)?.some((id) => {
      const r = this.index.records[id];
      return (
        this.index.subfiles[r.subfile].manufacturer ===
          watch.deviceModel.manufacturer &&
        this.index.subfiles[r.subfile].product === watch.deviceModel.product &&
        r.definition.fields.some((f) => this.watchField(r, f, this.raw(r)))
      );
    });
    return match ? words(settings.messageName) : `Message ${message}`;
  }
  private garminField(record: RecordRef, wire: WireField) {
    if (
      wire.developer !== undefined ||
      this.index.subfiles[record.subfile].manufacturer !== 1
    )
      return;
    const field = garminExtensions[record.definition.message]?.fields[wire.id];
    return field &&
      field.baseType === wire.type &&
      (field.baseType === 7
        ? wire.size > 0
        : field.array
          ? wire.size > 0 && wire.size % field.fieldSize === 0
          : field.fieldSize === wire.size)
      ? field
      : undefined;
  }
  field(
    record: RecordRef,
    wire: WireField,
    raw: Record<string, RawValue>,
  ): FieldInfo {
    const key = fieldKey(wire);
    const cache =
      this.fieldCache.get(record.definition) ?? new Map<string, FieldInfo>();
    this.fieldCache.set(record.definition, cache);
    if (wire.developer !== undefined) {
      const info = this.developer(record, wire);
      const cacheKey = `${key}:${info?.position}`;
      const existing = cache.get(cacheKey);
      if (existing) return existing;
      const result = {
        key,
        id: wire.id,
        name: info?.name ?? `Developer ${wire.developer}:${wire.id}`,
        type: TYPE_NAMES[info?.type ?? wire.type] ?? "byte",
        units: info?.units ?? "",
        scale: info?.scale ?? 1,
        offset: info?.offset ?? 0,
        unknown: !info,
        developer: true,
      };
      cache.set(cacheKey, result);
      return result;
    }
    const fixedKey = `fixed:${key}:${wire.type}:${wire.size}`;
    const fixed = cache.get(fixedKey);
    if (fixed) return fixed;
    const profile = Profile.messages[record.definition.message];
    const official = profile?.fields[wire.id];
    const supplemental = this.garminField(record, wire);
    const variant = supplemental?.variants?.find((v) =>
      v.when.some((condition) => {
        const controller = record.definition.fields.find(
          (f) => f.id === condition.id && f.developer === undefined,
        );
        return (
          controller &&
          (profile?.fields[controller.id] ||
            this.garminField(record, controller)) &&
          raw[String(controller.id)] === condition.value
        );
      }),
    )?.field;
    const watchInfo = this.watchField(record, wire, raw);
    // A generic reference must not bypass stricter device-specific layout guards.
    const guardedWatchField =
      this.index.subfiles[record.subfile].product ===
        watch.deviceModel.product &&
      watch.messages[record.definition.message]?.fields[wire.id];
    const extra =
      watchInfo ?? (guardedWatchField ? undefined : (variant ?? supplemental));
    const definition = activeField(record.definition.message, wire.id, raw);
    const type =
      definition?.type ?? extra?.type ?? TYPE_NAMES[wire.type] ?? "byte";
    const cacheKey = `${key}:${definition?.name}:${extra?.fieldName}`;
    const existing = cache.get(cacheKey);
    if (existing) return existing;
    const units = first(definition?.units, extra?.units ?? "");
    const accelerometer = record.definition.message === 165;
    const calibratedAcceleration =
      accelerometer && wire.id >= 5 && wire.id <= 7 && units === "g";
    const result = {
      key,
      id: wire.id,
      name: words(definition?.name ?? extra?.fieldName ?? `Field ${wire.id}`),
      type,
      units:
        calibratedAcceleration || (accelerometer && units === "mG")
          ? "mg"
          : units === "semicircles"
            ? "deg"
            : units,
      semicircles: units === "semicircles",
      scale: definition ? first(definition.scale, 1) : (extra?.scale ?? 1),
      offset: definition ? first(definition.offset, 0) : (extra?.offset ?? 0),
      values: {
        ...(this.index.subfiles[record.subfile].manufacturer === 1
          ? garminValues(type)
          : {}),
        ...extra?.values,
        ...(type === "dateTime" || type === "localDateTime"
          ? {}
          : Profile.types[type]),
      },
      bitmask: extra?.bitmask,
      description: extra?.description,
      unknown: !official && !extra,
      developer: false,
    };
    cache.set(cacheKey, result);
    if (
      !official?.subFields.length &&
      !supplemental?.variants?.length &&
      !watch.messages[record.definition.message]?.fields[wire.id]?.recordGuard
        ?.messageIndexRequired
    )
      cache.set(fixedKey, result);
    return result;
  }
  cell(
    record: RecordRef,
    wire: WireField,
    raw: RawValue,
    info: FieldInfo,
  ): Cell {
    const type =
      wire.developer === undefined
        ? wire.type
        : (this.developer(record, wire)?.type ?? wire.type);
    const convert = (value: Scalar): Scalar => {
      if (!valid(value, type)) return null;
      if (typeof value === "string") return value;
      if (typeof value === "bigint")
        return info.scale === 1 && info.offset === 0
          ? value
          : fixedBigInt(value, info.scale ?? 1, info.offset ?? 0);
      if (value === null) return null;
      if (info.type === "dateTime" || info.type === "localDateTime") {
        const text = timestampIso(value);
        if (text === null) return null;
        // FIT local_date_time is a wall-clock value, not a UTC instant.
        return info.type === "localDateTime" ? text.slice(0, -1) : text;
      }
      if (info.bitmask) {
        let remaining = BigInt(Math.trunc(value));
        const labels: string[] = [];
        for (const [code, label] of Object.entries(info.values ?? {})) {
          const bits = BigInt(code);
          if (bits !== 0n && (remaining & bits) === bits) {
            labels.push(words(label));
            remaining &= ~bits;
          }
        }
        if (remaining || !labels.length)
          labels.push(
            remaining === 0n
              ? words(info.values?.["0"] ?? "0")
              : `0x${remaining.toString(16)}`,
          );
        return labels.join(" | ");
      }
      const label = info.values?.[String(value)];
      if (label) return words(label);
      if (info.semicircles) return (value * 180) / 2147483648;
      return value / (info.scale || 1) - (info.offset ?? 0);
    };
    const value = Array.isArray(raw) ? raw.map(convert) : convert(raw);
    return {
      raw,
      value,
      numeric:
        info.type !== "dateTime" &&
        info.type !== "localDateTime" &&
        !info.bitmask &&
        !Object.keys(info.values ?? {}).length &&
        type !== 7,
    };
  }
}
