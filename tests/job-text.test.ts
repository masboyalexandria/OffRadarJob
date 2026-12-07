import { describe, expect, it } from "vitest";
import { jobFingerprint, jobSearchText, normalizeFingerprintPart } from "../src/matching/job-text.js";
import { Job } from "../src/types/domain.js";

const NOW = 1_750_000_000_000;

function job(overrides: Partial<Job> & Pick<Job, "id">): Job {
  return {
    companyId: "comp_northwind",
    careerPageId: "page_northwind",
    title: "Senior Backend Engineer",
    seniorityLevel: "senior",
    techCategory: "backend_systems",
    isTechRole: true,
    employmentType: "full-time",
    location: "Chicago, IL",
    isRemote: true,
    remoteScope: "us",
    skills: ["TypeScript", "PostgreSQL", "Cloudflare Workers"],
    descriptionSummary: "Build reliable distributed job ingestion pipelines.",
    rawContent: "Full job posting content.",
    applyType: "url",
    applyTarget: `https://northwind.example/jobs/${overrides.id}`,
    status: "open",
    contentHash: `hash_${overrides.id}`,
    firstSeenAt: NOW - 86_400_000,
    lastSeenAt: NOW,
    ...overrides,
  };
}

describe("job-text helpers", () => {
  it("normalizes fingerprint parts by lowercasing, collapsing non-alphanumerics, and trimming", () => {
    expect(normalizeFingerprintPart("  Senior/Staff Engineer (Remote)! ")).toBe("senior staff engineer remote");
    expect(normalizeFingerprintPart("C++ / Node.js___Lead---2026")).toBe("c node js lead 2026");
    expect(normalizeFingerprintPart("   ---!!!   ")).toBe("");
  });

  it("produces consistent jobFingerprints across case and punctuation differences", () => {
    const first = job({
      id: "job_1",
      title: "Senior/Staff Engineer (Remote)!",
      applyTarget: "https://Northwind.Example/Jobs/Apply?id=42",
    });
    const second = job({
      id: "job_2",
      title: "  senior staff engineer remote ",
      applyTarget: "https://northwind.example/jobs/apply?id=42",
    });
    const otherCompany = job({
      id: "job_3",
      companyId: "comp_southwind",
      title: first.title,
      applyTarget: first.applyTarget,
    });

    expect(jobFingerprint(first)).toBe(
      "comp_northwind|senior staff engineer remote|https northwind example jobs apply id 42",
    );
    expect(jobFingerprint(first)).toBe(jobFingerprint(second));
    expect(jobFingerprint(first)).not.toBe(jobFingerprint(otherCompany));
  });

  it("builds jobSearchText with newline-joined fields, empty defaults, and 8000-char rawContent cap", () => {
    const basic = job({
      id: "job_basic",
      title: "Staff Platform Engineer",
      location: "Remote, US",
      descriptionSummary: "Own core platform infrastructure.",
      rawContent: "Detailed responsibilities.",
      skills: ["Go", "SQLite"],
    });
    expect(jobSearchText(basic)).toBe(
      ["Staff Platform Engineer", "Remote, US", "Own core platform infrastructure.", "Detailed responsibilities.", "Go SQLite"].join("\n"),
    );

    const missingOptionals = job({
      id: "job_missing",
      title: "Backend Engineer",
      location: undefined,
      descriptionSummary: undefined,
      rawContent: undefined,
      skills: ["TypeScript"],
    });
    expect(jobSearchText(missingOptionals)).toBe(["Backend Engineer", "", "", "", "TypeScript"].join("\n"));

    const oversizedRaw = `${"x".repeat(8_000)}TAIL_SHOULD_BE_TRUNCATED`;
    const truncated = job({
      id: "job_long_raw",
      rawContent: oversizedRaw,
    });
    const lines = jobSearchText(truncated).split("\n");
    expect(lines[3]).toHaveLength(8_000);
    expect(lines[3]).toBe("x".repeat(8_000));
    expect(lines[3]).not.toContain("TAIL_SHOULD_BE_TRUNCATED");
  });

  // The fingerprint decides which jobs are dropped as duplicates, so the
  // lossy cases below are pinned as specification: if normalization ever
  // learns to handle non-ASCII text, these tests should fail loudly and be
  // updated deliberately, not silently change which jobs collide.
  it("pins lossy non-ASCII normalization: diacritics become separators, so distinct names can collide", () => {
    expect(normalizeFingerprintPart("Zürich")).toBe("z rich");
    expect(normalizeFingerprintPart("São Paulo")).toBe("s o paulo");
    expect(normalizeFingerprintPart("Crème brûlée")).toBe("cr me br l e");

    // Two different spellings collapse to the same fingerprint part.
    expect(normalizeFingerprintPart("Zürich")).toBe(normalizeFingerprintPart("Z Rich"));
    expect(normalizeFingerprintPart("São Paulo")).toBe(normalizeFingerprintPart("S O Paulo"));

    const applyTarget = "https://northwind.example/jobs/apply?id=7";
    const zurich = job({ id: "job_zurich", title: "Zürich Engineer", applyTarget });
    const zRich = job({ id: "job_zrich", title: "Z Rich Engineer", applyTarget });
    expect(jobFingerprint(zurich)).toBe(jobFingerprint(zRich));
  });

  it("uses Unicode-default lower-casing for Turkish dotted capital I, independent of runtime locale", () => {
    // "İ" lower-cases to "i" + U+0307 (combining dot above) under the
    // Unicode default mapping used by toLowerCase(); the combining dot is
    // not [a-z0-9], so it becomes a separator and is trimmed at the edge.
    expect(normalizeFingerprintPart("İ")).toBe("i");
    expect(normalizeFingerprintPart("İSTANBUL")).toBe("i stanbul");
  });

  it("pins jobSearchText part order and count: five parts, empty optionals keep their slots", () => {
    const full = job({
      id: "job_parts",
      title: "Staff Platform Engineer",
      location: "Remote, US",
      descriptionSummary: "Own core platform infrastructure.",
      rawContent: "Detailed responsibilities.",
      skills: ["Go", "SQLite"],
    });
    const parts = jobSearchText(full).split("\n");
    expect(parts).toHaveLength(5);
    expect(parts).toEqual([
      "Staff Platform Engineer",
      "Remote, US",
      "Own core platform infrastructure.",
      "Detailed responsibilities.",
      "Go SQLite",
    ]);

    // A missing optional is observable only as an empty slot (a doubled
    // newline), never as a shifted index for the fields after it.
    const missing = job({
      id: "job_parts_missing",
      title: "Backend Engineer",
      location: undefined,
      descriptionSummary: undefined,
      rawContent: undefined,
      skills: ["TypeScript"],
    });
    const missingParts = jobSearchText(missing).split("\n");
    expect(missingParts).toHaveLength(5);
    expect(missingParts[0]).toBe("Backend Engineer");
    expect(missingParts[1]).toBe("");
    expect(missingParts[2]).toBe("");
    expect(missingParts[3]).toBe("");
    expect(missingParts[4]).toBe("TypeScript");
  });

  it("pins the 8000 code-unit rawContent cut: a surrogate pair straddling the limit is split, one ending at it is kept", () => {
    // slice(0, 8000) cuts UTF-16 code units, not code points: an emoji
    // whose two code units straddle position 8000 leaves a lone high
    // surrogate at the end of the search text.
    const straddling = job({
      id: "job_surrogate_split",
      rawContent: `${"a".repeat(7_999)}😀tail`,
    });
    const splitRaw = jobSearchText(straddling).split("\n")[3];
    expect(splitRaw).toHaveLength(8_000);
    expect(splitRaw?.charCodeAt(7_999)).toBe(0xd83d);
    expect(splitRaw).not.toContain("😀");
    expect(splitRaw).not.toContain("tail");

    const exactBoundary = job({
      id: "job_surrogate_exact",
      rawContent: `${"a".repeat(7_998)}😀`,
    });
    const exactRaw = jobSearchText(exactBoundary).split("\n")[3];
    expect(exactRaw).toHaveLength(8_000);
    expect(exactRaw?.endsWith("😀")).toBe(true);
  });
});
