import assert from "node:assert/strict";
import test from "node:test";
import { Profile } from "@garmin/fitsdk";
import { FitDocument } from "../src/document/document";
import { NumericReader } from "../src/document/numeric-reader";
import { chart, chartPoints, sensors } from "../src/document/series";
import { exportDocument } from "../src/export/export";
import { idleJob } from "../src/protocol/reader";
import { file, type Field } from "./fixtures";

async function fixture() {
  const bytes = file(
    Array.from({ length: 12 }, (_, i) => ({
      message: 165,
      fields: [
        [253, 6, 1100000000 + i],
        [0, 4, 0],
        [1, 4, [0, 10, 20]],
        [2, 4, [100, 200, 300]],
        [5, 8, [1000, -500, NaN]],
        [6, 8, [250, -1250, 0]],
        [7, 8, [2000, -2000, 0]],
        [8, 3, [1000, -500, 0]],
        [9, 3, [250, -1250, 0]],
        [10, 3, [2000, -2000, 0]],
      ] as Field[],
      little: i % 2 === 0,
    })),
    false,
  );
  return { bytes, document: await FitDocument.open(bytes, "acceleration.fit") };
}

test("accelerometer tables and fast readers label native mg without rescaling raw data", async () => {
  const { bytes, document } = await fixture();
  const before = bytes.slice();
  const fields = document.getFields(165, false);
  for (const id of [5, 6, 7, 8, 9, 10])
    assert.equal(fields.find((f) => f.id === id)?.units, "mg");
  assert.equal(fields.find((f) => f.id === 2)?.units, "counts");
  const id = document.recordIds(165)[0];
  const cells = document.cells(id);
  assert.deepEqual(cells["5"].value, [1000, -500, null]);
  assert.deepEqual(cells["6"].value, [250, -1250, 0]);
  assert.deepEqual(cells["7"].value, [2000, -2000, 0]);
  assert.deepEqual(cells["8"].value, [1000, -500, 0]);
  assert.deepEqual(cells["2"].value, [100, 200, 300]);
  assert.deepEqual(cells["5"].raw, [1000, -500, NaN]);
  const reader = new NumericReader(document, ["5", "6", "7"], false);
  assert.deepEqual(
    reader.read(id).map((c) => c?.value),
    [cells["5"].value, cells["6"].value, cells["7"].value],
  );
  for (const developer of [false, true]) {
    const table = await document.table({
      message: 165,
      developer,
      page: 0,
      size: 20,
    });
    assert.equal(
      table.fields.find((f) => f.id === 5)?.units,
      "mg",
    );
    assert.deepEqual(
      table.rows[0].cells["5"][developer ? "raw" : "value"],
      developer ? [1000, -500, NaN] : [1000, -500, null],
    );
  }
  assert.deepEqual(bytes, before);
  assert.equal(Profile.messages[165].fields[5].units, "g");
});

test("chart samples and CSV/JSON exports retain native mg in both modes", async () => {
  const { document } = await fixture();
  for (const developer of [false, true]) {
    const sensor = sensors(document, developer).find((s) => s.key === "165:5")!;
    assert.equal(sensor.units, "mg");
    const points = [];
    for await (const point of chartPoints(
      document,
      sensor,
      developer,
      idleJob(),
    ))
      points.push(point);
    assert.deepEqual(
      points.slice(0, 3).map((p) => p.value),
      [1000, -500, null],
    );
    const plot = await chart(document, {
      sensors: [sensor.key],
      developer,
      width: 100,
    });
    assert.equal(plot.sensors[0].units, sensor.units);
    assert.ok(
      plot.series[sensor.key].some((p) => p.value === -500),
    );
    const json = JSON.parse(
      await (
        await exportDocument(document, {
          format: "json",
          sensors: [sensor.key],
          developer,
        })
      ).blob.text(),
    );
    assert.equal(json.sensors[0].units, sensor.units);
    assert.deepEqual(json.series[sensor.key], points);
    const csv = await (
      await exportDocument(document, { format: "csv", message: 165, developer })
    ).blob.text();
    assert.ok(
      csv.includes(developer ? '"[1000, -500, NaN]"' : '"[1000, -500, ]"'),
    );
  }
});

test("gyroscope units and calibrated values are unaffected", async () => {
  const document = await FitDocument.open(
    file([{ message: 164, fields: [[5, 8, [1, -0.5, 0]]] }], false),
    "gyro.fit",
  );
  assert.equal(document.getFields(164, false)[0].units, "deg/s");
  assert.deepEqual(document.cells(0)["5"].value, [1, -0.5, 0]);
});
