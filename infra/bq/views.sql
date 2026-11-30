-- Placeholders ${PROJECT} and ${DATASET} are substituted by infra/bootstrap.sh.
CREATE OR REPLACE VIEW `${PROJECT}.${DATASET}.events_dedup` AS
SELECT * EXCEPT (rn) FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY ts) AS rn
  FROM `${PROJECT}.${DATASET}.events`
) WHERE rn = 1;

CREATE OR REPLACE VIEW `${PROJECT}.${DATASET}.review_items_latest` AS
SELECT * FROM `${PROJECT}.${DATASET}.review_items`
WHERE (report_id, snapshot_ts) IN (
  SELECT AS STRUCT report_id, MAX(snapshot_ts) FROM `${PROJECT}.${DATASET}.review_items` GROUP BY report_id
);
