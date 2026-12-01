# Comparison LLM bake-off

Run 2026-12-01, prompt `compare-v1`, 10 real PR fixtures, labelled by hand (build agent) from comment text; labels are in scripts/bakeoff-golden.json. Total spend ≈ $0.027 (cap $5). Small, single-labeller set: treat differences under ~5 points as noise.

Metric: F1 of comment→finding same_issue judgements (raw model output, before the deterministic location caps that apply to every model), plus category and substantive accuracy. Most golden comments match none of our PR-level findings, so F1 mostly measures false positives; category and substantive accuracy carry the signal.

| model                                    | F1  | precision | recall | category acc | substantive acc | failed cases | cost $ | p50 ms | p95 ms |
| ---------------------------------------- | --- | --------- | ------ | ------------ | --------------- | ------------ | ------ | ------ | ------ |
| heuristic                                | 1   | 1         | 1      | 0.217        | 0.885           | 0            | 0      | 0      | 0      |
| anthropic:claude-haiku-5-5               | 1   | 1         | 1      | 0.783        | 0.923           | 0            | 0.0026 | 1456   | 3038   |
| fireworks:deepseek-v4p1-flash            | 1   | 1         | 1      | 0.913        | 0.962           | 0            | 0.0072 | 1670   | 3551   |
| fireworks:glm-5p3-flash                  | 1   | 1         | 1      | 0.913        | 1               | 0            | 0.0059 | 5121   | 26086  |
| fireworks:nemotron-lightning-3p5-30b-a3b | 1   | 1         | 1      | 0.696        | 0.769           | 0            | 0.0066 | 5602   | 9015   |
| fireworks:minimax-m3                     | 1   | 1         | 1      | 0.783        | 0.962           | 0            | 0.0044 | 757    | 1882   |

## Reading the results (honest caveats)

- 23 labelled comments across 9 PRs (one PR had nothing to send), one labeller. One comment is ~4 points: differences between the LLMs are noise; the gap to the heuristic is not.
- Our findings on these PRs are mostly PR-level (no file), so almost no comment truly matches one. The planned "+8 pts F1" rule therefore cannot be evaluated (F1 is degenerate). On the measurable axes every LLM beats the heuristic by a wide margin: category accuracy 0.70–0.91 vs 0.22, substantive accuracy up to 1.0 vs 0.89.
- Cost is negligible: ~$0.003–0.007 per full 10-PR run (≈ $0.0005 per PR). The $5 cap was not approached (total bake-off spend ≈ $0.03 per pass).
- `gpt-oss-120b` returned HTTP 404 on the serverless endpoint, so it was dropped. Fireworks model ids were verified against the live catalog (`/inference/v1/models`).
- glm-5p3-flash had a 26 s p95 and nemotron-lightning was the least accurate; neither is recommended.

## Recommendation for DECIDE-11 (owner decides; nothing is enabled in production)

Chain `["fireworks:deepseek-v4p1-flash", "anthropic:claude-haiku-5-5"]` (best accuracy at low cost, Anthropic as fallback), or `["anthropic:claude-haiku-5-5", "fireworks:minimax-m3"]` if you prefer Anthropic's data terms for the primary. Start with `LLM_SAMPLE_RATE` 0.2 and widen after checking agreement in the admin panel. Heuristic remains the default and the fallback.
