METAMORPHIC REASONING — derive the task's METAMORPHIC RELATIONS: properties that must hold ACROSS related inputs
even when you don't know the exact expected output. Common shapes:
  • inverse — decode(encode(x)) == x; parse(format(x)) == x
  • idempotence — f(f(x)) == f(x) (normalize, dedupe, clamp)
  • order-independence / commutativity — result is the same regardless of input order (sum, set ops)
  • scaling / monotonicity — more/greater input yields not-less output; doubling input doubles the count
  • symmetry / sign — f(-x) relates to f(x); swapping two symmetric args preserves the result
Use them TWO ways:
1. DISAMBIGUATE the spec — a relation the brief leaves unclear is a QUESTION to resolve (or state your assumption
   explicitly), not to guess silently.
2. ADD METAMORPHIC TESTS — assert these relations. They catch bugs a single input/output example misses and need
   NO authoritative expected value. Prefer a metamorphic assertion over a hardcoded expected output when the exact
   value isn't authoritative (this also avoids the hardcoded-answer-table anti-pattern).
