import type { WorkerRequest, WorkerResponsePayload } from "../model";
import { FitDocument } from "./document";
import { createJob } from "./jobs";
import { loadFile } from "./files";
import { ImportSizeError } from "./input";
import { MapCache } from "./map-cache";
import { ChartCache } from "./chart-cache";
import { exportDocument } from "../export/export";
import { addSummaryDiagnostics } from "../repair/repair";
import { MapPlaybackIndex } from "./map-playback";
import { sensors } from "./series";

const scope = self as unknown as DedicatedWorkerGlobalScope;
let document: FitDocument | undefined;
let sourceView: { source: number; document: FitDocument } | undefined;
let activeDocument = 0;
let mapPlayback:
  { document: FitDocument; id: number; index: MapPlaybackIndex } | undefined;
let latestMapRequest = 0;
const jobs = new Map<number, AbortController>();
const charts = new ChartCache();
const maps = new MapCache();
scope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  const send = (payload: WorkerResponsePayload) =>
    scope.postMessage({
      ...payload,
      requestId: request.requestId,
      documentId: request.documentId,
    });
  const abortUnclaimedOutput = async (error: unknown) => {
    if (request.kind === "export" && request.stream && !request.stream.locked)
      await request.stream.abort(error).catch(() => {});
  };
  if (request.kind === "cancel") {
    jobs.get(request.target)?.abort();
    send({ kind: "result", result: null });
    return;
  }
  if (request.kind === "dispose") {
    for (const job of jobs.values()) job.abort();
    document = undefined;
    sourceView = undefined;
    mapPlayback = undefined;
    charts.clear();
    maps.clear();
    jobs.clear();
    scope.close();
    return;
  }
  if (request.kind === "open") {
    for (const job of jobs.values()) job.abort();
    document = undefined;
    sourceView = undefined;
    mapPlayback = undefined;
    charts.clear();
    maps.clear();
    activeDocument = request.documentId;
  } else if (request.documentId !== activeDocument || !document) {
    await abortUnclaimedOutput(new Error("This document is no longer active."));
    send({ kind: "error", message: "This document is no longer active." });
    return;
  }
  const controller = new AbortController();
  jobs.set(request.requestId, controller);
  const job = createJob(controller.signal, (completed, total, phase) =>
    send({ kind: "progress", completed, total, phase }),
  );
  try {
    let current = document;
    if (request.kind !== "open" && request.source !== undefined) {
      const source = document!.sources[request.source];
      if (!Number.isInteger(request.source) || !source || source.error)
        throw new Error(source?.error ?? "The source file is unavailable.");
      if (sourceView?.source === request.source) current = sourceView.document;
      else {
        current = await FitDocument.open(
          document!.index.bytes.subarray(source.start, source.end),
          source.filename,
          job,
        );
        await addSummaryDiagnostics(current, job);
        await job.yield();
        if (request.documentId !== activeDocument)
          throw new DOMException("Cancelled", "AbortError");
        sourceView = { source: request.source, document: current };
      }
    }
    let result: Extract<WorkerResponsePayload, { kind: "result" }>["result"];
    switch (request.kind) {
      case "open": {
        const source = await loadFile(request.file, request.limit, job);
        const next = await FitDocument.openSources(
          source.sources,
          request.filename ?? source.filename,
          job,
        );
        await addSummaryDiagnostics(next, job);
        if (controller.signal.aborted || request.documentId !== activeDocument)
          throw new DOMException("Cancelled", "AbortError");
        document = next;
        result = next.summary();
        break;
      }
      case "summary":
        result = current!.summary();
        break;
      case "table":
        result = await current!.table(request.query, job);
        break;
      case "filter-options":
        result = await current!.filterOptions(
          request.message,
          request.developer,
          request.field,
          job,
        );
        break;
      case "singletons":
        result = await current!.singletons(request.developer, job);
        break;
      case "chart":
        result = await charts.query(current!, request.query, job, true);
        break;
      case "sensor-candidates":
        result = sensors(current!, request.developer);
        break;
      case "map": {
        latestMapRequest = request.requestId;
        mapPlayback = undefined;
        const { data: map, index } = await maps.query(
          current!,
          job,
          request.dates,
        );
        await job.yield();
        if (
          latestMapRequest !== request.requestId ||
          request.documentId !== activeDocument
        )
          throw new DOMException("Cancelled", "AbortError");
        mapPlayback = { document: current!, id: request.requestId, index };
        result = {
          ...map,
          playback: { id: request.requestId, routes: index.routes },
        };
        break;
      }
      case "map-position":
      case "map-nearest":
      case "map-viewport":
        if (
          !mapPlayback ||
          mapPlayback.document !== current ||
          mapPlayback.id !== request.mapId
        )
          throw new Error("The map timeline is no longer active.");
        if (request.kind === "map-viewport") {
          result = await mapPlayback.index.spatial.viewport(
            request.viewport,
            request.hidden,
            job,
          );
        } else if (request.kind === "map-nearest") {
          const point = await mapPlayback.index.spatial.nearest(
            request.route,
            request.lat,
            request.lon,
            job,
          );
          const record = point && current!.index.records[point.record];
          const cells =
            point &&
            current!.cells(point.record, true, new Set(["78", "2", "5"]));
          const elevation = cells?.["78"]?.value ?? cells?.["2"]?.value;
          const distance = cells?.["5"]?.value;
          result = point && {
            ...point,
            time: record?.timestamp,
            ...(typeof elevation === "number" ? { elevation } : {}),
            ...(typeof distance === "number" ? { distance } : {}),
          };
        } else
          result = await mapPlayback.index.position(
            current!,
            request.time,
            request.routes,
            job,
          );
        break;
      case "diagnostics": {
        const size = Math.min(100, Math.max(1, Math.trunc(request.size) || 50));
        const issues = current!.index.diagnostics;
        const page = Math.max(
          0,
          Math.min(
            Math.ceil(issues.length / size) - 1,
            Math.trunc(request.page) || 0,
          ),
        );
        result = {
          issues: issues.slice(page * size, (page + 1) * size).map((issue) => ({
            ...issue,
            messageId:
              issue.record === undefined
                ? undefined
                : current!.index.records[issue.record]?.definition.message,
          })),
          total: issues.length,
          page,
          size,
        };
        break;
      }
      case "export":
        result = await exportDocument(
          current!,
          request.query,
          job,
          request.stream,
        );
        break;
    }
    if (controller.signal.aborted)
      throw new DOMException("Cancelled", "AbortError");
    send({ kind: "result", result });
  } catch (error) {
    await abortUnclaimedOutput(error);
    send({
      kind: "error",
      message: (error as Error).message,
      code: error instanceof ImportSizeError ? "import-size-limit" : undefined,
      aborted:
        controller.signal.aborted || (error as Error).name === "AbortError",
    });
  } finally {
    jobs.delete(request.requestId);
  }
};
