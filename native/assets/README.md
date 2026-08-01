# Native runtime assets

This directory contains deterministic assets shipped with the native binary and
container image. The current bundle contains fallback fonts used by the software
renderer. Do not replace, subset, or regenerate these files without visual,
layout, fingerprint, CPU, and memory regression evidence.

Font provenance and licenses are recorded in `fonts/README.md` and the adjacent
license files. Packaging must keep those notices with the font files.
