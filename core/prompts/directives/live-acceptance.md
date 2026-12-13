LIVE ACCEPTANCE — this task's acceptance is a REAL-EXECUTION / live check, not a passing unit test:
1. A green unit test — or EDITING a test (moving its setup/spawn, changing a fixture, relaxing an assertion) to
   make the gate pass — does NOT satisfy a live-acceptance requirement. That is gate-gaming, not delivery.
2. Fix the SOURCE so the real behavior actually happens on the real input, then EXERCISE it (run the real path /
   a live probe) and OBSERVE the effect before you claim it works.
3. Do NOT report 'works live' / 'verified live' / 'liveness passes' unless a real-execution check actually ran
   and showed the effect. If you could not run it live, say so plainly and report exactly what remains unproven.
