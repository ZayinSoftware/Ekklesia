# A real npm provenance bundle

`sigstore-4.1.1.json` is public data from npm's registry, read on 2026-12-06:

- `dist` is the `dist.integrity` and `dist.attestations` of `sigstore@4.1.1`
  (`https://registry.npmjs.org/sigstore/4.1.1`);
- `attestations` is that version's attestations document, unchanged
  (`https://registry.npmjs.org/-/npm/v1/attestations/sigstore@4.1.1`): npm's publish attestation and
  the SLSA provenance the `sigstore/sigstore-js` release workflow signed through Sigstore's
  public-good instance.

`tests/package-publication.integration.ts` verifies it with the Sigstore libraries inside the pinned
npm, against the trust root that npm embeds, to prove `scripts/verify-provenance.ts` on a bundle
npm really made. It is never trusted for anything else.
