# Validation experiments

This closed-PR snapshot is for reference. Files use a text suffix to keep them out of runners, package entry points and test discovery. Each file is the original Git blob at its linked revision. Inspect the matching tree for imports, runtime requirements and additional cases.

| Question | Original source |
| --- | --- |
| Which combinations of input, cancellation and reuse fail together? | [probes/pairwise.mjs](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/245029a850d998b47a07aaa80e6e7afcfed8c6cf/probes/pairwise.mjs) |
| Which combinations of input, cancellation and reuse fail together? | [probes/three-way.mjs](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/245029a850d998b47a07aaa80e6e7afcfed8c6cf/probes/three-way.mjs) |
| Which mistakes survive when each side is tested alone? | [ci/composition-lab.mjs](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/678c6dc62696fa93617760d8f74fad6a1c96f61c/ci/composition-lab.mjs) |
| Which mistakes survive when each side is tested alone? | [ci/risk-model.mjs](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/678c6dc62696fa93617760d8f74fad6a1c96f61c/ci/risk-model.mjs) |
| How did release checks drive a real session, ACL fixture and compiler? | [tests/support/release-session.mjs](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/ae86519996ee513683621bc242f5b5455b718502/tests/support/release-session.mjs) |
| How did release checks drive a real session, ACL fixture and compiler? | [tests/support/release-acl.mjs](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/ae86519996ee513683621bc242f5b5455b718502/tests/support/release-acl.mjs) |
| How did release checks drive a real session, ACL fixture and compiler? | [tests/support/release-typescript.mjs](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/ae86519996ee513683621bc242f5b5455b718502/tests/support/release-typescript.mjs) |
| How did the preview compare exact reuse with an intentional fingerprint mismatch? | [ci/rehearsal.mjs](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f6d33d59490764e804b9df6eeab25a09c26c3281/ci/rehearsal.mjs) |
| How did the preview compare exact reuse with an intentional fingerprint mismatch? | [.github/workflows/rehearsal.yml](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f6d33d59490764e804b9df6eeab25a09c26c3281/.github/workflows/rehearsal.yml) |
| How did the preview compare exact reuse with an intentional fingerprint mismatch? | [.github/workflows/rehearsal-fallback.yml](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/f6d33d59490764e804b9df6eeab25a09c26c3281/.github/workflows/rehearsal-fallback.yml) |
| How did the first drill collect the Windows readings? | [.github/workflows/rehearsal-measure.yml](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/5e8db85c3bc2f09ed91871d3d29e2b6430232014/.github/workflows/rehearsal-measure.yml) |
| How did the restart control separate lost temporary files from background wake-ups? | [.github/workflows/rehearsal-issues.yml](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/6d78445e1c5352227834a3c72cf0d58d1b1d1435/.github/workflows/rehearsal-issues.yml) |

The [earlier split run](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/tree/9f238e09c19b7cbecd77e99edb226017694bc907) used the same preview adapter with a different branch and version. For the earlier compatibility comparison see [the original workflow](https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace/blob/c5a74b9/.github/workflows/rehearsal-issues.yml). Historical measurements do not qualify a release.
