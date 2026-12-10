import { describe, expect, it } from "vitest";
import { pickerLogins, vaultLogins } from "./credential-vault";
import type { Credential } from "./desktop";

const shared: Credential = {
  id: "shared-1",
  name: "Core switch",
  username: "netops",
  scope: "shared",
};
const session: Credential = {
  id: "session-1",
  name: "Lab",
  username: "netops",
  scope: "session",
};

describe("credential vault scoping", () => {
  it("keeps session logins out of the shared vault list", () => {
    expect(vaultLogins([shared, session])).toEqual([shared]);
  });

  it("offers only shared logins to devices that use none", () => {
    expect(pickerLogins([shared, session], null).map(({ label }) => label)).toEqual([
      "Core switch · netops",
    ]);
  });

  it("keeps the login a session device already uses, marked as its own", () => {
    const options = pickerLogins([shared, session], "session-1");
    expect(options.map(({ label }) => label)).toEqual([
      "Core switch · netops",
      "Lab · netops (this session)",
    ]);
    expect(options[1].credential.id).toBe("session-1");
  });

  it("leaves an unknown selection to the unavailable placeholder", () => {
    expect(pickerLogins([shared, session], "gone-1")).toHaveLength(1);
  });
});
