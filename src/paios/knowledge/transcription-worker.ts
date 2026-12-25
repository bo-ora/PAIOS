import { parentPort, workerData } from "node:worker_threads";

import { processAudioRecord } from "./audio-processing.js";
import type {
  TranscriptionJob,
  TranscriptionOutcome,
} from "./transcription.js";

/** Entry of the worker thread of `createWorkerTranscription`. */
function transcribe(): TranscriptionOutcome {
  const { dataRoot, recordId, settings } = workerData as TranscriptionJob;
  try {
    return { result: processAudioRecord(dataRoot, recordId, settings) };
  } catch (error) {
    // Cloning an error between threads loses the codes that tell a locked
    // store from a broken setup.
    const { message, code, errcode, errstr } = error as Error & {
      code?: unknown;
      errcode?: unknown;
      errstr?: unknown;
    };
    return { failure: { message, code, errcode, errstr } };
  }
}

parentPort?.postMessage(transcribe());
