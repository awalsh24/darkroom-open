---
name: ship-item
description: Implement one backlog item end to end in an isolated worktree and open a draft PR.
disable-model-invocation: true
---
Backlog item: $ARGUMENTS

1. Find this item in the backlog and read its tags (files/area, dependencies). Only touch that area. If the fix requires changes outside it, stop and tell me why instead of expanding scope.
2. Reproduce first: write a failing test for the bug, or a test covering the feature.
3. Fix at the root cause. No band-aid workarounds, no tolerance hacks, no weakening existing tests.
4. Run the full build and test suite. All must pass.
5. If it's a UI change and browser tools are available, run the app, click through the affected flow, and take a screenshot.
6. Commit with a clear message, push the branch, and open a draft PR with: what changed, root cause, how you verified it.
7. Mark the item done in the backlog in that same PR.
If anything is ambiguous, ask me instead of guessing.
