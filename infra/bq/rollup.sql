-- Idempotent nightly rollup into daily_rollups, keyed (day, metric, dim).
-- Parameters: @day (DATE). Run by POST /internal/rollup (Phase 5.6). Starter metrics; extended in Phase 5.
MERGE `${PROJECT}.${DATASET}.daily_rollups` T
USING (
  SELECT DATE(ts) AS day, CONCAT('events:', name) AS metric, '' AS dim, COUNT(*) AS value
  FROM `${PROJECT}.${DATASET}.events_dedup`
  WHERE DATE(ts) = @day AND NOT IFNULL(synthetic, FALSE)
  GROUP BY day, metric
  UNION ALL
  SELECT DATE(ts), 'dau', '', COUNT(DISTINCT visitor_id)
  FROM `${PROJECT}.${DATASET}.events_dedup`
  WHERE DATE(ts) = @day AND NOT IFNULL(synthetic, FALSE)
  GROUP BY 1
) S
ON T.day = S.day AND T.metric = S.metric AND IFNULL(T.dim, '') = IFNULL(S.dim, '')
WHEN MATCHED THEN UPDATE SET value = S.value
WHEN NOT MATCHED THEN INSERT (day, metric, dim, value) VALUES (S.day, S.metric, S.dim, S.value);
