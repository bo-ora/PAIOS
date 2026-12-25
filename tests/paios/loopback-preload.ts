import { loopbackFetch } from "./loopback-fetch.js";

/**
 * Loaded into the unchanged program with `NODE_OPTIONS=--import`, so that what
 * it asks of the outside reaches the servers of the test.
 */
globalThis.fetch = (input, init) => {
  if (input instanceof Request) {
    throw new Error("The stand-in takes an address only.");
  }
  return loopbackFetch(input, init);
};
