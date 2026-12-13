# Prove the contract

1. Write target-native tests that pin the WIRE contract per operation — e.g. an httptest-style server asserting
   method, path, query (including how null/empty serialize), headers (auth scheme, ETag, Content-Disposition
   with RFC 5987 for non-ASCII), and status handling (a 206 stays observable).
2. Keep streaming variants streaming: assert the error-type split the source has, not a collapsed sync path.
3. Match the source's serialization of dates and numbers (e.g. Instant.toString()), not the runtime default.
4. Run the target toolchain's own check if it is on PATH. If it is absent, say so plainly — an unrun check is
   not a green check.
