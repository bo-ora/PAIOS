import { Worker } from "node:worker_threads";

import type {
  AudioProcessingOptions,
  AudioProcessingResult,
} from "./audio-processing.js";

/** Turns a stored, pending voice record into text without holding up others. */
export interface Transcription {
  run(recordId: string): Promise<AudioProcessingResult>;
}

/** The program was stopped, which says nothing about the recording. */
export class TranscriptionInterruptedError extends Error {
  override name = "TranscriptionInterruptedError";
}

/**
 * Ctrl+C reaches every program of a terminal, so a transcription that fails
 * during a stop was most likely ended by it. It counts as not done.
 */
export function interruptible(
  transcription: Transcription,
  signal: AbortSignal,
): Transcription {
  return {
    async run(recordId) {
      const result = await transcription.run(recordId);
      if (result.status === "failed" && signal.aborted) {
        throw new TranscriptionInterruptedError(
          "The transcription was interrupted.",
        );
      }
      return result;
    },
  };
}

/** Settings that can be handed to another thread: no functions. */
export interface TranscriptionSettings {
  normalizer: Omit<AudioProcessingOptions["normalizer"], "runProcess">;
  transcriber: Omit<AudioProcessingOptions["transcriber"], "runProcess">;
}

export interface TranscriptionJob {
  dataRoot: string;
  recordId: string;
  settings: TranscriptionSettings;
}

export type TranscriptionOutcome =
  | { result: AudioProcessingResult }
  | {
      failure: {
        message: string;
        code?: unknown;
        errcode?: unknown;
        errstr?: unknown;
      };
    };

function runWorker(job: TranscriptionJob): Promise<AudioProcessingResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./transcription-worker.js", import.meta.url),
      { workerData: job },
    );
    worker.once("message", (outcome: TranscriptionOutcome) => {
      if ("result" in outcome) {
        resolve(outcome.result);
      } else {
        const { message, ...codes } = outcome.failure;
        reject(Object.assign(new Error(message), codes));
      }
    });
    worker.once("error", reject);
    worker.once("exit", () =>
      reject(new Error("The transcription worker ended without a result.")),
    );
  });
}

/** One worker thread at a time: whisper uses the whole processor. */
export function createWorkerTranscription(
  dataRoot: string,
  settings: TranscriptionSettings,
): Transcription {
  let last: Promise<unknown> = Promise.resolve();
  return {
    run(recordId) {
      const result = last.then(() =>
        runWorker({ dataRoot, recordId, settings }),
      );
      last = result.catch(() => undefined);
      return result;
    },
  };
}
