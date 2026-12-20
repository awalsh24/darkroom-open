---
name: review-pr
description: Fresh-eyes review of a worker's PR before I merge it.
disable-model-invocation: true
---
Review PR $ARGUMENTS with gh. You did not write this code, so be skeptical.
1. Read the linked backlog item. Does the PR actually solve it, at the root cause?
2. Check for workarounds, scope creep outside the item's tagged area, weakened or deleted tests, and leftover debug code.
3. Check out the branch, run build and tests yourself.
4. Check whether it conflicts with other open PRs (gh pr list).
5. Give me a verdict: MERGE, FIX FIRST (list exact fixes), or REJECT. If FIX FIRST and the fixes are small, make them, push, and re-run tests.
