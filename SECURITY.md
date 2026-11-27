# Security

Please report vulnerabilities privately to **core@gaussia.app**. Do not open a public issue.

Include what you found, how to reproduce it and what it affects. We will reply within a few days.

In scope: anything that makes `gaussia-match` accept something it should not. In particular:

- `verifyReveal` accepting a reveal that does not open the commitment, or two different inputs giving the same commitment.
- `canonicalJson` or `resultHash` giving the same output for results with different values (beyond the documented 6-decimal rounding), or different output for the same data.
- A weak or predictable salt from `randomSalt`.

Out of scope for this version: on-chain contracts (none are deployed; an on-chain verifier is planned) and the job coordinator service.
