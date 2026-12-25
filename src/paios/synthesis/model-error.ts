/**
 * Failures of a model provider (ADR-0009 §6). The messages are fixed words:
 * they go to the log, so they never repeat what a model or a person wrote.
 */
export class ModelError extends Error {}

/** The model answered, but not in the form it was asked for. */
export class ModelOutputError extends ModelError {}

/** The subscription's allowance is used up, or as good as. */
export class ModelLimitError extends ModelError {
  constructor(
    /** Absent when the provider does not tell it. */
    readonly resetsAt?: Date,
  ) {
    super("The model's usage limit is reached.");
  }
}

/** The provider began to spend paid credits and is not asked any more. */
export class PaidCreditsError extends ModelError {
  constructor() {
    super("The model spent paid usage credits; it is not used until a restart.");
  }
}
