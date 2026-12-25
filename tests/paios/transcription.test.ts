import * as assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { addAudio, getRecord } from "../../src/paios/knowledge/records.js";
import { isStorageFailure } from "../../src/paios/knowledge/storage-failure.js";
import {
  createWorkerTranscription,
  type Transcription,
} from "../../src/paios/knowledge/transcription.js";
import {
  canonicalWav,
  fakeAudioOptions,
  inlineTranscription,
  wavBytes,
} from "./telegram-fakes.js";

interface Bench {
  root: string;
  transcription: Transcription;
  recordId: string;
}

function rootWithVoice(): { root: string; recordId: string } {
  const root = mkdtempSync(join(tmpdir(), "paios-transcription-"));
  const voice = join(root, "voice.wav");
  writeFileSync(voice, wavBytes());
  return { root, recordId: addAudio(root, voice).id };
}

function inline(): Bench {
  const { root, recordId } = rootWithVoice();
  const options = fakeAudioOptions(root, "spoken words");
  return { root, recordId, transcription: inlineTranscription(root, options) };
}

/** The real worker, with shell scripts in place of ffmpeg and whisper. */
function worker(whisperSeconds = 0): Bench {
  const { root, recordId } = rootWithVoice();
  const program = (name: string, body: string): string => {
    const path = join(root, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o700);
    return path;
  };
  const wav = join(root, "normalized-fixture.wav");
  writeFileSync(wav, canonicalWav());
  const { normalizer, transcriber } = fakeAudioOptions(root, "");
  return {
    root,
    recordId,
    transcription: createWorkerTranscription(root, {
      normalizer: {
        temporaryRoot: normalizer.temporaryRoot,
        ffmpegCommand: program("ffmpeg", `cp '${wav}' "\${17}"`),
      },
      transcriber: {
        temporaryRoot: transcriber.temporaryRoot,
        modelPath: transcriber.modelPath,
        whisperVersion: transcriber.whisperVersion,
        whisperCommand: program(
          "whisper-cli",
          `sleep ${whisperSeconds}\nprintf 'spoken words' > "\${9}.txt"`,
        ),
      },
    }),
  };
}

for (const [name, start] of [
  ["the worker", worker],
  ["the inline fake", inline],
] as const) {
  test(`${name} fills in a pending voice record, and leaves a ready one alone`, async () => {
    const { root, transcription, recordId } = start();
    assert.equal(getRecord(root, recordId)?.state, "pending");
    assert.equal((await transcription.run(recordId)).status, "succeeded");
    const record = getRecord(root, recordId);
    assert.deepEqual([record?.state, record?.normalizedText], ["ready", "spoken words"]);
    assert.equal((await transcription.run(recordId)).status, "already-ready");
  });

  test(`${name} refuses a record that does not exist`, async () => {
    await assert.rejects(start().transcription.run("missing"), /existing audio record/);
  });
}

test("this thread goes on working while the worker transcribes", async () => {
  const { transcription, recordId } = worker(0.5);
  let ticks = 0;
  const timer = setInterval(() => (ticks += 1), 20);
  await transcription.run(recordId);
  clearInterval(timer);
  assert.ok(ticks >= 10, `only ${ticks} ticks`);
});

test("a locked store is still recognized when the worker meets it", async () => {
  const { root, transcription, recordId } = worker();
  const holder = new DatabaseSync(join(root, "knowledge.sqlite"));
  holder.exec("BEGIN EXCLUSIVE");
  try {
    await assert.rejects(transcription.run(recordId), isStorageFailure);
  } finally {
    holder.close();
  }
});
