---
name: token-frugal
description: Reduce repeated context and verbose tool output during coding work when token usage matters.
---

Keep the requested scope and correctness checks while reducing repeated input.

- Discover file paths with `rg --files`; locate symbols with a scoped `rg -n` before reading whole files. Expand the search when the first scope misses relevant code.
- Read the relevant function and its callers using `read` with `offset`/`limit`. Re-read when files change, earlier output was incomplete, or correctness depends on surrounding code.
- Keep full test logs on disk when they are large. Return the exit code and relevant failure details; never treat a truncated log or missing middle section as proof of success.
- When a tool result says it is an incomplete excerpt, retrieve the archived evidence needed for a decision. Use paginated `read`; for a very long single line, use a targeted search or byte range through `bash`. Keep the recovery request bounded.
- Keep stable project rules in AGENTS.md; load detailed references only when applicable. Preserve the skill's essential constraints when reading sections.
- For authorized delegation, pass the objective, owned files, constraints, acceptance checks, and necessary findings. Avoid cloning the entire conversation unless the worker needs it. Count worker usage in the total.
- At a task boundary, retain decisions, changed paths, test results, and open work in a concise handoff. Use `/compact` or a new session when continuity costs outweigh carrying the history.
- Report the result and evidence concisely unless the user requests detail. Do not omit requested explanations or necessary verification to meet an arbitrary token target.
