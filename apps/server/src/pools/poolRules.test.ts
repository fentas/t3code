// Fork: agent pools.
import { describe, expect, it } from "vite-plus/test";

import {
  canDecide,
  canWriteKnowledge,
  normalizeName,
  parseKnowledgeFile,
  renderKnowledgeFile,
  scoreEntry,
  similarity,
  slugify,
  terms,
} from "./poolRules.ts";

const at = "2026-12-30T12:00:00.000Z";
const lead = {
  agentId: "lead",
  role: "lead" as const,
  aim: "",
  joinedAt: at,
  expiresAt: null,
  via: null,
};
const member = {
  agentId: "member",
  role: "member" as const,
  aim: "",
  joinedAt: at,
  expiresAt: null,
  via: null,
};
const expiredLead = { ...lead, agentId: "old", expiresAt: "2026-01-01T00:00:00.000Z" };

describe("poolRules", () => {
  it("normalizes names to short handles", () => {
    expect(normalizeName(" Steward ")).toBe("steward");
    expect(normalizeName("ops-dev")).toBe("ops-dev");
    expect(normalizeName("-x")).toBeUndefined();
    expect(normalizeName("a b")).toBeUndefined();
    expect(normalizeName("x".repeat(33))).toBeUndefined();
  });

  it("lets only the owner decide unless the pool hands decisions to its active leads", () => {
    const ownerPool = {
      approval: "owner" as const,
      knowledgeWrite: "members" as const,
      members: [lead, member],
    };
    const leadsPool = {
      ...ownerPool,
      approval: "leads" as const,
      members: [lead, member, expiredLead],
    };
    expect(canDecide(ownerPool, { kind: "owner" }, at)).toBe(true);
    expect(canDecide(ownerPool, { kind: "agent", agentId: "lead" }, at)).toBe(false);
    expect(canDecide(leadsPool, { kind: "agent", agentId: "lead" }, at)).toBe(true);
    expect(canDecide(leadsPool, { kind: "agent", agentId: "member" }, at)).toBe(false);
    expect(canDecide(leadsPool, { kind: "agent", agentId: "old" }, at)).toBe(false);
  });

  it("checks knowledge write access per pool setting", () => {
    const pool = { approval: "owner" as const, members: [lead, member] };
    expect(
      canWriteKnowledge(
        { ...pool, knowledgeWrite: "members" },
        { kind: "agent", agentId: "member" },
        at,
      ),
    ).toBe(true);
    expect(
      canWriteKnowledge(
        { ...pool, knowledgeWrite: "leads" },
        { kind: "agent", agentId: "member" },
        at,
      ),
    ).toBe(false);
    expect(
      canWriteKnowledge(
        { ...pool, knowledgeWrite: "leads" },
        { kind: "agent", agentId: "lead" },
        at,
      ),
    ).toBe(true);
    expect(
      canWriteKnowledge(
        { ...pool, knowledgeWrite: "owner" },
        { kind: "agent", agentId: "lead" },
        at,
      ),
    ).toBe(false);
    expect(canWriteKnowledge({ ...pool, knowledgeWrite: "owner" }, { kind: "owner" }, at)).toBe(
      true,
    );
  });

  it("round-trips knowledge files and reads plain Markdown", () => {
    const entry = {
      title: 'Astra resume drops "piped" stdin',
      kind: "lesson" as const,
      tags: ["astra", "codex"],
      author: "steward",
      updatedAt: at,
      body: "Pass the prompt as an argument.\n\nDetails.",
    };
    expect(parseKnowledgeFile(renderKnowledgeFile(entry), { slug: "x", updatedAt: at })).toEqual(
      entry,
    );
    const plain = parseKnowledgeFile("# Notes\n\nSome text", { slug: "notes", updatedAt: at });
    expect(plain.title).toBe("notes");
    expect(plain.kind).toBe("reference");
    expect(plain.body).toBe("# Notes\n\nSome text");
  });

  it("makes slugs, scores search hits and spots similar entries", () => {
    expect(slugify("GitHub: continue-on-error reports success!")).toBe(
      "github-continue-on-error-reports-success",
    );
    expect(slugify("???")).toBe("entry");
    expect(terms("The heavy-lock is for the host")).toEqual(["heavy", "lock", "host"]);
    const entry = { title: "Heavy lock", tags: ["host"], body: "Take the heavy lock for builds." };
    expect(scoreEntry(["heavy", "host"], entry)).toBeGreaterThan(scoreEntry(["builds"], entry));
    expect(scoreEntry(["unrelated"], entry)).toBe(0);
    expect(
      similarity(entry, { title: "Host heavy lock", tags: [], body: "builds take the lock" }),
    ).toBeGreaterThan(0.45);
  });
});
