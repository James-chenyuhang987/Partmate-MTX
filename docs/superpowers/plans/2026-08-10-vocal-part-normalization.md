# Vocal Part Normalization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Normalize OMR MusicXML to the user-requested number of vocal staves so rendering and export share the same corrected document.

**Architecture:** Add a focused, text-preserving MusicXML normalization module beside the existing movement merger. The client sends the existing scan hint as a request header; the OMR job applies normalization after merge/repair and returns metadata describing the result.

**Tech Stack:** TypeScript, browser XMLHttpRequest, Node.js ESM, MusicXML, Vitest

---

### Task 1: Profile And Select Vocal Parts

**Files:**
- Create: `server/normalize-vocal-parts.mjs`
- Create: `server/normalize-vocal-parts.test.mjs`

- [ ] **Step 1: Write failing selection tests**

Create synthetic MusicXML fixtures for two sparse residue parts, two active vocal parts, and a two-staff piano part. Assert that `normalizeVocalParts(xml, 2)` selects the active vocal parts, preserves piano, and never removes a sparse part when only two vocal candidates exist.

```js
const result = normalizeVocalParts(score([
  part('P1', 'Voice', { pitched: 7, activeMeasures: 7 }),
  part('P2', 'Voice', { pitched: 4, activeMeasures: 4 }),
  part('P3', 'Voice', { pitched: 184, activeMeasures: 90 }),
  part('P4', 'Voice', { pitched: 164, activeMeasures: 86 }),
  part('P5', 'Piano', { pitched: 300, activeMeasures: 100, staves: 2 }),
]), 2);
expect(result.removedPartIds).toEqual(['P1', 'P2']);
expect(result.xml).toContain('<part id="P5">');
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npx vitest run server/normalize-vocal-parts.test.mjs`

Expected: FAIL because `normalize-vocal-parts.mjs` does not exist.

- [ ] **Step 3: Implement profiling and conservative residue selection**

Implement and export:

```js
export function parseVocalPartsHint(value) { /* integer 1..4 or null */ }
export function normalizeVocalParts(xml, expectedVocalParts) { /* result metadata + XML */ }
```

Profile each part by pitched notes, active measures, staves, name, and chord ratio. Keep at least `expectedVocalParts` candidates and prune surplus parts only when both activity dimensions are below the baseline ratios.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run: `npx vitest run server/normalize-vocal-parts.test.mjs`

Expected: PASS for classification and residue-preservation cases.

### Task 2: Merge Meaningful Physical Parts Into Logical Staves

**Files:**
- Modify: `server/normalize-vocal-parts.mjs`
- Modify: `server/normalize-vocal-parts.test.mjs`

- [ ] **Step 1: Write failing merge tests**

Add a four-active-voices-to-two test. Assert two vocal `<part>` elements remain, all source pitches occur in the result, merged notes have non-colliding `<voice>` values, and piano remains byte-equivalent.

```js
expect(result.vocalPartsBefore).toBe(4);
expect(result.vocalPartsAfter).toBe(2);
expect(pitchedSteps(result.xml)).toEqual(expect.arrayContaining(['C', 'D', 'E', 'F']));
expect(countVocalParts(result.xml)).toBe(2);
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npx vitest run server/normalize-vocal-parts.test.mjs`

Expected: FAIL because surplus meaningful parts are not merged.

- [ ] **Step 3: Implement measure-by-measure voice merging**

Partition meaningful vocal parts into contiguous groups. Keep each group's first part as target, append later parts using a full-measure `<backup>`, remap voices, rewrite staff references to 1, and scale duration-bearing elements to a common divisions value.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run: `npx vitest run server/normalize-vocal-parts.test.mjs`

Expected: PASS with no lost pitched notes and exactly the requested vocal-part count.

### Task 3: Carry The Hint Through The OMR Job

**Files:**
- Modify: `src/main.ts`
- Modify: `server/omr-server.mjs`
- Modify: `server/normalize-vocal-parts.test.mjs`

- [ ] **Step 1: Write a failing hint-parser test**

```js
expect(parseVocalPartsHint('2')).toBe(2);
expect(parseVocalPartsHint('0')).toBeNull();
expect(parseVocalPartsHint('5')).toBeNull();
expect(parseVocalPartsHint('auto')).toBeNull();
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npx vitest run server/normalize-vocal-parts.test.mjs`

Expected: FAIL until strict header parsing exists.

- [ ] **Step 3: Send and apply the hint**

Extend `uploadFile` with optional request headers and call it with:

```ts
const headers = hints?.vocalParts ? { 'x-vocal-parts': String(hints.vocalParts) } : undefined;
await uploadFile('/api/omr', file, onProgress, headers);
```

Parse the header while creating the job. After `fixZeroDurationRests`, call `normalizeVocalParts`, store normalization metadata on the job, and expose response headers for normalized count, removed parts, and warnings.

- [ ] **Step 4: Run typecheck and focused tests**

Run: `npx tsc --noEmit && npx vitest run server/normalize-vocal-parts.test.mjs`

Expected: PASS.

### Task 4: User Feedback And Full Regression

**Files:**
- Modify: `src/main.ts`
- Test: `server/normalize-vocal-parts.test.mjs`
- Test: `src/score/parser.test.ts`

- [ ] **Step 1: Add response-status behavior**

Read `x-normalized-vocal-parts`, `x-pruned-parts`, and `x-normalize-warning`. Include successful cleanup in the completion status and show a clear warning when the server returned the original score after a normalization error.

- [ ] **Step 2: Run the complete automated suite**

Run: `npm run build && npm test`

Expected: production build succeeds and all test files pass.

- [ ] **Step 3: Check the real exported artifact**

Run the normalizer against `/Users/lewiswu/Downloads/once upon a december.musicxml` when present. Expected: two vocal `<score-part>` / `<part>` pairs plus the unchanged two-staff piano part; P1/P2 residue absent; resulting XML loads in OSMD.

- [ ] **Step 4: Commit implementation**

```bash
git add src/main.ts server/omr-server.mjs server/normalize-vocal-parts.mjs server/normalize-vocal-parts.test.mjs docs/superpowers
git commit -m "Normalize OMR output to expected vocal staves"
```
