import { main } from "../../src/paios/cli.js";
import { loopbackFetch } from "./loopback-fetch.js";

/**
 * The real program, except that its requests to Telegram go to a server on this
 * machine and a request to any other place fails. What it starts in the
 * background is this program again.
 */
process.exitCode = await main(process.argv.slice(2), { fetch: loopbackFetch });
