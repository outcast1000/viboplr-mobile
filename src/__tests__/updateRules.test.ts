import { describe, expect, it } from "vitest";
import { formatSize, humanizeUpdateError } from "../update/rules";

describe("humanizeUpdateError", () => {
  it("names Android's install failures by their code", () => {
    expect(humanizeUpdateError("INSTALL_CONFLICT: Package conflicts", "install")).toMatch(/isn't signed like/);
    expect(humanizeUpdateError("INSTALL_STORAGE: no room", "install")).toMatch(/free space/);
    expect(humanizeUpdateError("INSTALL_INCOMPATIBLE: abi", "install")).toMatch(/doesn't support this phone/);
  });

  it("explains a download that didn't match the release", () => {
    expect(humanizeUpdateError("checksum mismatch: the download is sha256:aa, the release says sha256:bb", "install")).toMatch(
      /didn't match the release/,
    );
  });

  it("blames GitHub, not the connection, for its own outages", () => {
    expect(humanizeUpdateError("GitHub releases request failed: HTTP status server error (503 Service Unavailable)", "check")).toMatch(
      /GitHub is temporarily unavailable/,
    );
    expect(humanizeUpdateError("HTTP status client error (403 Forbidden)", "check")).toMatch(/limiting/);
  });

  it("tells a check from a download when the network fails", () => {
    expect(humanizeUpdateError("error sending request: dns error", "check")).toMatch(/check for updates/);
    expect(humanizeUpdateError("download interrupted: reset", "install")).toMatch(/download was interrupted/);
  });

  it("falls back to a plain sentence per stage", () => {
    expect(humanizeUpdateError("something odd", "check")).toBe("Couldn't check for updates.");
    expect(humanizeUpdateError("something odd", "install")).toBe("The update couldn't be installed.");
  });
});

describe("formatSize", () => {
  it("rounds to a readable unit", () => {
    expect(formatSize(50_593_792)).toBe("48.3 MB");
    expect(formatSize(2048)).toBe("2 KB");
    expect(formatSize(12)).toBe("12 B");
  });
});
