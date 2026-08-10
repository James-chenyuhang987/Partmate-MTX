# Vocal Part Normalization Design

## Goal

When a user supplies an expected vocal-part count for an OMR scan, return a MusicXML document with exactly that many vocal staves while preserving accompaniment and meaningful vocal material. Rendering, practice-part extraction, pitch correction, and export must all consume the same normalized document.

## Input And Output Contract

- The scan dialog's `vocalParts` value is sent to `POST /api/omr` as `x-vocal-parts` when it is an integer from 1 through 4.
- Automatic mode omits the header and leaves the OMR MusicXML structure unchanged.
- The server normalizes plain, uncompressed MusicXML after movement merging and zero-duration-rest repair.
- A normalized response remains `.musicxml`; no second client-only score representation is introduced.

## Classification

Each physical MusicXML part is profiled using pitched-note count, active-measure count, staff count, name, and chord-note ratio.

Accompaniment is excluded from vocal normalization when any of these signals is present:

- the part declares multiple staves;
- the name identifies piano, keyboard, organ, accompaniment, or equivalent Chinese terms;
- chord continuations account for a substantial share of pitched notes.

The strongest expected number of vocal parts form the activity baseline. A surplus part is treated as OMR residue only when both its pitched-note count and active-measure count are small relative to that baseline. The algorithm never prunes below the requested count, so a legitimate late-entry or short vocal part remains when it is required to satisfy the user's explicit count.

## Normalization

After residue removal, remaining vocal parts retain score order and are divided into the requested number of contiguous groups. This preserves the conventional top-to-bottom relationship of adjacent divisi staves.

For a group containing multiple physical parts:

- the first part becomes the target staff;
- later parts are merged measure by measure as additional MusicXML voices;
- their `<staff>` references are rewritten to staff 1;
- voice numbers are remapped to avoid collisions;
- note, backup, and forward durations are scaled to a common divisions value when necessary;
- the merged source `<score-part>` and `<part>` elements are removed.

Parts classified as OMR residue are removed only after the meaningful material has been assigned. Accompaniment parts pass through unchanged.

## Failure Handling

OMR recognition is expensive, so a normalization error does not discard a successful recognition result. The server returns the repaired original MusicXML, records a warning header, and the client tells the user that vocal-part cleanup was not applied. Invalid or missing hints are treated as automatic mode.

## Verification

Automated tests cover:

- sparse OMR residue before real vocal parts;
- preservation of a sparse part when it is needed to reach the requested count;
- four meaningful vocal staves merged into two logical staves without note loss;
- accompaniment preservation;
- invalid and automatic hints;
- request-header propagation and server response metadata.

The real `once upon a december.musicxml` artifact is used as a non-destructive fixture check when available: the expected result is two vocal parts plus the two-staff piano part.
