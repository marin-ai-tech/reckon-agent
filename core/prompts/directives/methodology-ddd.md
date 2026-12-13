METHODOLOGY — Domain-Driven Design (DDD). Build domain-FIRST:
1. Name the domain concepts this change touches and REUSE the project's existing ubiquitous language (the
   established component/system/entity names) — do not invent a parallel vocabulary for the same concept.
2. Model the change in the DOMAIN layer (the component / value object / system / aggregate) before wiring
   serialization, UI, or I/O around it.
3. Keep the domain model and its language consistent across layers and backends.
4. Put new domain logic in its own cohesive module — do not grow a god-file.
Localize the correct aggregate/module first, then change it at the domain level.
