import assert from "node:assert/strict";
import test from "node:test";
import { ChartCache } from "../src/document/chart-cache";
import { FitDocument } from "../src/document/document";
import { MapCache } from "../src/document/map-cache";
import { idleJob } from "../src/protocol/reader";
import { chartTimeDomain, chartZoomKey } from "../src/ui/chart-time";
import { activity, file, type Field } from "./fixtures";

test("shared time bounds keep time extrema dropped by downsampling and exclude sample indexes", async () => {
  const doc = await FitDocument.open(
    file(
      Array.from({ length: 512 }, (_, i) => ({
        message: 20,
        fields: [
          [253, 6, i === 42 ? 0 : i === 53 ? 10000 : 100 + i],
          [3, 2, 100 + (i % 5)],
        ] as Field[],
      })),
    ),
    "time.fit",
  );
  const chart = await new ChartCache().query(
    doc,
    { sensors: ["20:3"], developer: false, width: 4 },
    idleJob(),
    true,
  );
  const plot = chart.display![0];
  assert.ok(plot.points.length < 100);
  assert.ok(!plot.points.some((p) => p.time === 0));
  assert.deepEqual(
    chartTimeDomain([
      { ...plot, sensor: { axis: "time" } },
      { sensor: { axis: "sample" }, points: [{ time: 90000, value: 1 }] },
    ]),
    [0, 10000],
  );
  assert.equal(chartZoomKey({ key: "hr", axis: "time" }, true), undefined);
  assert.equal(chartZoomKey({ key: "hr", axis: "time" }, false), "hr");
  assert.equal(chartZoomKey({ key: "count", axis: "sample" }, true), "count");
});

test("map picking and viewport points use original visible records on straight, date-filtered tracks", async () => {
  const doc = await FitDocument.openSources(
    [0, 1].map((i) => ({ bytes: activity(1000), filename: i + ".fit" })),
    "folder",
  );
  const { data, index } = await new MapCache().query(doc, idleJob(), {
    start: 1100000100,
    end: 1100000900,
  });
  assert.deepEqual(
    data.tracks.map((t) => t.length),
    [2, 2],
  );
  const point = (await index.position(doc, 1100000500, [1], idleJob()))!;
  assert.equal(
    (await index.spatial.nearest(1, point.lat, point.lon, idleJob()))?.record,
    point.record,
  );
  assert.equal(
    await index.spatial.nearest(2, point.lat, point.lon, idleJob()),
    null,
  );
  const viewport = {
    west: point.lon - 0.0001,
    east: point.lon + 0.0001,
    south: point.lat - 0.0001,
    north: point.lat + 0.0001,
    columns: 40,
    rows: 40,
  };
  const dots = await index.spatial.viewport(viewport, [0], idleJob());
  assert.equal(dots[0], undefined);
  assert.ok(dots[1].length > 2 && dots[1].length <= 1600);
  assert.ok(dots[1].some((p) => p.record === point.record));
});

test("first table page reads only visible rows; opening a field filter loads and caches its values", async () => {
  const doc = await FitDocument.open(
    file(
      Array.from({ length: 150 }, (_, i) => ({
        message: 20,
        fields: [
          [253, 6, 100 + i],
          [42, 0, i % 3],
        ] as Field[],
      })),
    ),
    "enums.fit",
  );
  const cells = doc.cells.bind(doc);
  let reads = 0;
  doc.cells = (...args) => {
    reads++;
    return cells(...args);
  };
  const page = await doc.table({
    message: 20,
    developer: false,
    page: 0,
    size: 20,
  });
  assert.equal(page.rows.length, 20);
  assert.equal(reads, 20);
  const values = await doc.filterOptions(20, false, "42");
  assert.equal(values.length, 3);
  assert.equal(reads, 170);
  assert.deepEqual(await doc.filterOptions(20, false, "42"), values);
  assert.equal(reads, 170);
  assert.deepEqual(await doc.filterOptions(20, true, "42"), ["0", "1", "2"]);
});
