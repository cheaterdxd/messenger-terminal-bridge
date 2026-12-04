# Runtime license provenance

`BUN-LICENSE.md` is copied unmodified from Bun 1.4.5:

- Upstream commit: `a7733435cf40429e3b35c36072769df2052b80f1` (`bun-v1.4.5`).
- Source: https://github.com/oven-sh/bun/blob/a7733435cf40429e3b35c36072769df2052b80f1/LICENSE.md

It describes Bun's runtime, JavaScriptCore/WebKit and linked-library licensing/relink instructions. This material is upstream's, not relicensed as project-authored MIT text. The build requires the pinned Bun version so the runtime notice does not silently drift.

Builds additionally collect installed packages' LICENSE/NOTICE/COPYING files and metadata into `THIRD_PARTY_NOTICES/`. That inventory is deliberately overinclusive (development dependencies can appear even when not bundled). It is not a legal certification or a substitute for reviewing all redistribution obligations before publishing a release.
