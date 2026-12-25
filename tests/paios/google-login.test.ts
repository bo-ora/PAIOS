import * as assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { runCli } from "../../src/paios/cli.js";
import { FakeGoogle, googleClient, googleCredentials } from "./fake-google.js";
import { createRepositoryFixture, type RepositoryFixture } from "./fixtures.js";

let fixtures: RepositoryFixture[] = [];
afterEach(() => {
  for (const { cleanup } of fixtures) {
    cleanup();
  }
  fixtures = [];
});

const environment = {
  GOOGLE_CLIENT_ID: googleClient.clientId,
  GOOGLE_CLIENT_SECRET: googleClient.clientSecret,
};

/** Runs the command with a person who follows the address it prints. */
async function login(
  given: { environment?: Record<string, string>; isIgnored?: boolean; args?: string[] } = {},
): Promise<{ code: number; out: string; err: string; settings: string; google: FakeGoogle }> {
  const fixture = createRepositoryFixture();
  fixtures.push(fixture);
  if (given.isIgnored !== false) {
    writeFileSync(join(fixture.root, ".gitignore"), ".local/\n");
  }
  const google = new FakeGoogle();
  let out = "";
  let err = "";
  let visit: Promise<unknown> | undefined;
  const code = await runCli(
    given.args ?? ["assistant", "google-login"],
    fixture.root,
    {
      stdout: (text) => {
        out += text;
        const address = /https:\/\/accounts\.google\.com\S+/.exec(text)?.[0];
        if (address !== undefined) {
          visit = fetch(google.consent(address)).then((response) => response.text());
        }
      },
      stderr: (text) => {
        err += text;
      },
    },
    { environment: given.environment ?? environment, stdin: () => "", fetch: google.fetch },
  );
  await visit;
  const settings = join(fixture.root, ".local", "secrets.env");
  return { code, out, err, google, settings: existsSync(settings) ? readFileSync(settings, "utf8") : "" };
}

test("google-login stores the token and never shows it", async () => {
  const { code, out, err, settings } = await login();
  assert.equal(code, 0, err);
  assert.equal(settings, `GOOGLE_REFRESH_TOKEN='${googleCredentials.refreshToken}'\n`);
  assert.ok(!`${out}${err}`.includes(googleCredentials.refreshToken));
  assert.ok(!`${out}${err}`.includes(googleClient.clientSecret));
  assert.match(out, /secrets\.env/);
  assert.match(out, /paios assistant stop, then .*paios assistant start/);
});

test("google-login needs the client of the owner's Google project", async () => {
  const { code, err, google } = await login({ environment: { GOOGLE_CLIENT_ID: "x" } });
  assert.equal(code, 2);
  assert.match(err, /GOOGLE_CLIENT_SECRET.*credentials\.md/);
  assert.deepEqual(google.requests, []);
});

test("google-login does not begin when Git could pick the token up", async () => {
  const { code, out, err, settings } = await login({ isIgnored: false });
  assert.equal(code, 2);
  assert.match(err, /ignored by Git/);
  assert.doesNotMatch(out, /accounts\.google/);
  assert.equal(settings, "");
});

test("google-login tells why a sign-in failed", async () => {
  const { code, err, settings } = await login({
    environment: { ...environment, GOOGLE_CLIENT_SECRET: "wrong" },
  });
  assert.equal(code, 1);
  assert.match(err, /GOOGLE_CLIENT_SECRET/);
  assert.equal(settings, "");
});

test("an unknown assistant command shows how it is used", async () => {
  const { code, err } = await login({ args: ["assistant", "logout"] });
  assert.equal(code, 2);
  assert.match(err, /assistant google-login/);
});

test("the doctor tells whether a calendar is configured, which is optional", async () => {
  const settings = { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_OWNER_ID: "100" };
  const doctor = ["telegram", "doctor"];
  assert.match((await login({ args: doctor, environment: settings })).out, /Google calendar and email: not configured \(optional/);
  const signedOut = await login({ args: doctor, environment: { ...settings, ...environment } });
  assert.match(signedOut.out, /Google calendar and email: not signed in \(run '\.\/paios assistant google-login'\)/);
  const ready = await login({
    args: doctor,
    environment: { ...settings, ...environment, GOOGLE_REFRESH_TOKEN: googleCredentials.refreshToken },
  });
  assert.match(ready.out, /Google calendar and email: configured/);
  assert.ok(!ready.out.includes(googleCredentials.refreshToken));
});
